import React, { useState, useEffect, useMemo, useRef } from "react";
import { initializeApp } from "firebase/app";
import {
  getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, linkWithCredential, EmailAuthProvider, signOut,
} from "firebase/auth";
import {
  getFirestore, collection, doc, onSnapshot, setDoc, addDoc, deleteDoc, updateDoc,
  query, where, getDocs, runTransaction, arrayUnion, arrayRemove,
} from "firebase/firestore";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar, Cell } from "recharts";
import {
  Dumbbell, CalendarDays, Trophy, Rss, BarChart3, LayoutList, Plus, Minus, Check,
  Trash2, Copy, Pencil, X, Flame, Star, Play, LogOut, UserCircle, Timer,
} from "lucide-react";

/* ---------- Firebase ---------- */
// Paste your own config here, or inject __firebase_config / __app_id from your host.
const cfg = {
  apiKey: "AIzaSyDJhGnNX9iu5ol4U_UEmo8l-bukIbDhVQ0",
  authDomain: "seiben.firebaseapp.com",
  projectId: "seiben",
  storageBucket: "seiben.firebasestorage.app",
  messagingSenderId: "1059100951509",
  appId: "1:1059100951509:web:f5c843da0e1ee4a5c1b35c",
  measurementId: "G-H63YEDTWL0",
};
const APP_ID = typeof __app_id !== "undefined" ? __app_id : "sieben";
const app = initializeApp(cfg);
const auth = getAuth(app);
const db = getFirestore(app);
const pub = (...p) => collection(db, "artifacts", APP_ID, "public", "data", ...p);
const priv = (uid) => collection(db, "artifacts", APP_ID, "users", uid, "routines");

/* ---------- Local-first workout storage ----------
   IndexedDB is the browser-safe equivalent of a temporary local file. It survives
   route changes and reloads, and keeps completed workouts in an outbox until Firebase confirms them.
*/
const LOCAL_DB_NAME = "sieben-workout-cache";
const LOCAL_DB_VERSION = 1;
const openLocalWorkoutDB = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
  const request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
  request.onupgradeneeded = () => {
    const localDb = request.result;
    if (!localDb.objectStoreNames.contains("drafts")) localDb.createObjectStore("drafts", { keyPath: "key" });
    if (!localDb.objectStoreNames.contains("outbox")) localDb.createObjectStore("outbox", { keyPath: "key" });
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error("Could not open local workout storage"));
});
const localPut = async (storeName, key, value) => {
  try {
    const localDb = await openLocalWorkoutDB();
    await new Promise((resolve, reject) => {
      const tx = localDb.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
    localDb.close();
  } catch (err) {
    try { localStorage.setItem(`sieben:${storeName}:${key}`, JSON.stringify(value)); }
    catch (fallbackErr) { console.error("Local workout save failed", err, fallbackErr); throw fallbackErr; }
  }
};
const localGet = async (storeName, key) => {
  try {
    const localDb = await openLocalWorkoutDB();
    const result = await new Promise((resolve, reject) => {
      const tx = localDb.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => reject(request.error);
    });
    localDb.close();
    if (result !== null) return result;
  } catch (err) { console.warn("IndexedDB read fallback", err); }
  try { const raw = localStorage.getItem(`sieben:${storeName}:${key}`); return raw ? JSON.parse(raw) : null; }
  catch { return null; }
};
const localGetAll = async (storeName) => {
  try {
    const localDb = await openLocalWorkoutDB();
    const result = await new Promise((resolve, reject) => {
      const tx = localDb.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve((request.result || []).map((x) => x.value));
      request.onerror = () => reject(request.error);
    });
    localDb.close();
    const prefix = `sieben:${storeName}:`, fallbackValues = [];
    try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key?.startsWith(prefix)) fallbackValues.push(JSON.parse(localStorage.getItem(key))); } } catch {}
    return [...result, ...fallbackValues];
  } catch (err) {
    console.warn("Could not read local outbox", err);
    const prefix = `sieben:${storeName}:`, values = [];
    try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key?.startsWith(prefix)) values.push(JSON.parse(localStorage.getItem(key))); } } catch {}
    return values;
  }
};
const localDelete = async (storeName, key) => {
  try {
    const localDb = await openLocalWorkoutDB();
    await new Promise((resolve, reject) => {
      const tx = localDb.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    localDb.close();
  } catch (err) { console.warn("Local delete fallback", err); }
  try { localStorage.removeItem(`sieben:${storeName}:${key}`); } catch {}
};
const syncWorkoutOutboxItem = async (item) => {
  const { uid, key, workoutData, editingId, templateId, templateExercises } = item;
  if (editingId) {
    await updateDoc(doc(pub("workouts"), editingId), workoutData);
  } else {
    const existingDocs = await getDocs(query(pub("workouts"), where("uid", "==", uid)));
    const sameDay = existingDocs.docs.find((d) => d.data().date === workoutData.date);
    if (sameDay) {
      if (sameDay.data().clientSaveId !== workoutData.clientSaveId) throw new Error("A workout already exists for this date.");
    } else {
      const workoutRef = doc(pub("workouts"), `${uid}_${workoutData.date}`);
      await runTransaction(db, async (tx) => {
        const existing = await tx.get(workoutRef);
        if (existing.exists()) {
          if (existing.data().clientSaveId !== workoutData.clientSaveId) throw new Error("A workout already exists for this date.");
        } else tx.set(workoutRef, { ...workoutData, reactions: {}, createdAt: Date.now() });
      });
    }
  }
  if (templateId && templateExercises) await updateDoc(doc(priv(uid), templateId), { exercises: templateExercises });
  await localDelete("outbox", key);
};

const APP_STYLES = `
  :root { color-scheme: dark; }
  body { background:#070d09; }
  .app-shell { background:#090f0b; color:#edf5ef; min-height:100vh; }
  .app-header { background:rgba(7,13,9,.88)!important; border-color:rgba(133,164,140,.14)!important; box-shadow:0 8px 32px rgba(0,0,0,.16); }
  .app-brand { letter-spacing:-.045em; }
  .app-main { max-width:1120px!important; padding:26px 22px 42px!important; }
  .app-card { background:#111a13!important; border:1px solid rgba(136,170,143,.13)!important; border-radius:16px!important; box-shadow:none; }
  .app-card:hover { border-color:rgba(93,184,119,.28)!important; }
  .app-primary { background:#101810!important; color:#86efac!important; border:1px solid rgba(74,222,128,.34)!important; border-radius:12px!important; box-shadow:none; }
  .app-primary:hover { background:#17251a!important; border-color:rgba(74,222,128,.6)!important; }
  .app-secondary { background:#1b2a20!important; color:#dce9df!important; border:1px solid rgba(140,174,147,.14); border-radius:12px!important; }
  .app-input { background:#0c160f!important; border:1px solid rgba(140,174,147,.20)!important; border-radius:11px!important; color:#eff7f0!important; }
  .app-input:focus { border-color:#82ce96!important; box-shadow:0 0 0 3px rgba(130,206,150,.10); }
  .app-nav { background:rgba(8,15,10,.94)!important; border-color:rgba(133,164,140,.16)!important; backdrop-filter:blur(18px); }
  .app-tab-active { color:#86efac!important; background:rgba(74,222,128,.08)!important; }
  .app-muted { color:#91a497; }
  .app-kicker { color:#86efac; font-size:10px; font-weight:800; letter-spacing:.18em; text-transform:uppercase; }
  .app-title { color:#f1f7f2; letter-spacing:-.045em; }
  .app-stat { background:#111a13; border:1px solid rgba(136,170,143,.13); border-radius:15px; padding:15px; min-width:0; }
  .app-stat-value { font-size:clamp(22px,3vw,30px); line-height:1; font-weight:900; letter-spacing:-.05em; color:#eaf5ec; }
  .app-divider { border-color:rgba(136,170,143,.13); }
  .app-exercise { background:#111a13; border:1px solid rgba(136,170,143,.13); border-radius:15px; overflow:hidden; }
  /* Set logging: anticipation (compress), decisive snap, then a one-second light sweep. */
  @keyframes set-log-tension-snap { 0%{transform:scale(1);filter:brightness(1)} 22%{transform:scale(.91);filter:brightness(.82)} 43%{transform:scale(1.13);filter:brightness(1.9)} 66%{transform:scale(.97);filter:brightness(1.35)} 82%{transform:scale(1.025)} 100%{transform:scale(1);filter:brightness(1)} }
  @keyframes strip-glow-sweep { 0%{transform:translateX(-125%);opacity:0} 12%{opacity:1} 78%{opacity:.9} 100%{transform:translateX(125%);opacity:0} }
  @keyframes exercise-slam { 0%{transform:translateY(0) scale(1);filter:brightness(1)} 18%{transform:translateY(3px) scale(.985)} 38%{transform:translateY(-16px) scale(1.025);filter:brightness(1.35)} 62%{transform:translateY(6px) scale(.985);filter:brightness(1.55)} 80%{transform:translateY(-2px) scale(1.008)} 100%{transform:translateY(0) scale(1)} }
  .app-exercise { position:relative; }
  .app-exercise.exercise-complete { border-color:rgba(74,222,128,.82); box-shadow:0 0 0 1px rgba(74,222,128,.2),0 0 30px rgba(34,197,94,.34),inset 0 0 24px rgba(34,197,94,.08); }
  .app-exercise.exercise-complete-pr { border-color:rgba(250,204,21,.95); box-shadow:0 0 0 1px rgba(250,204,21,.24),0 0 34px rgba(250,204,21,.4),inset 0 0 24px rgba(250,204,21,.1); }
  .exercise-feedback { animation:exercise-slam .78s cubic-bezier(.16,1,.3,1); }
  .app-exercise.exercise-complete::after { content:""; pointer-events:none; position:absolute; z-index:3; inset:0; transform:translateX(-125%); background:linear-gradient(105deg,transparent 0%,rgba(220,255,229,.02) 32%,rgba(220,255,229,.24) 48%,rgba(220,255,229,.06) 62%,transparent 100%); }
  .app-exercise.exercise-feedback::after { animation:strip-glow-sweep 1s cubic-bezier(.16,.7,.25,1) both; }
  .app-exercise.exercise-complete-pr.exercise-feedback::after { background:linear-gradient(105deg,transparent 0%,rgba(255,250,205,.02) 32%,rgba(255,239,140,.38) 48%,rgba(255,239,140,.08) 62%,transparent 100%); }
  .app-set-row { position:relative; isolation:isolate; overflow:hidden; border-radius:9px; }
  .app-set-row > * { position:relative; z-index:1; }
  .app-set-row::after { content:""; pointer-events:none; position:absolute; z-index:2; inset:0; transform:translateX(-125%); background:linear-gradient(100deg,transparent 0%,rgba(220,255,229,.02) 35%,rgba(134,239,172,.28) 50%,rgba(220,255,229,.05) 65%,transparent 100%); }
  .app-set-row.set-row-feedback::after { animation:strip-glow-sweep 1s cubic-bezier(.16,.7,.25,1) both; }
  .set-log-success { animation:set-log-tension-snap .46s cubic-bezier(.16,1,.3,1); }
  @media (prefers-reduced-motion:reduce){.exercise-feedback,.set-log-success,.app-set-row.set-row-feedback::after{animation-duration:.01ms!important}}
  .app-set-head { display:grid; grid-template-columns:42px minmax(68px,1fr) minmax(58px,1fr) 78px; gap:8px; align-items:center; color:#84988a; font-size:10px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; padding:0 8px 8px; }
  .app-set-row { display:grid; grid-template-columns:42px minmax(68px,1fr) minmax(58px,1fr) 78px; gap:8px; align-items:center; padding:7px 8px; border-top:1px solid rgba(136,170,143,.10); }
  .app-set-number { width:28px;height:28px;border-radius:9px;background:#1b2b20;color:#a9c4ae;display:grid;place-items:center;font-size:11px;font-weight:800; }
  .app-stepper { min-width:0; }
  .app-stepper input { width:100%; min-width:0; text-align:center; background:#09120c; border:1px solid rgba(136,170,143,.16); border-radius:9px; padding:9px 3px; color:#f1f7f2; font-weight:700; font-size:14px; }
  .app-done { background:#12351f!important;color:#86efac!important;border:1px solid rgba(74,222,128,.35)!important; }
  .app-mobile-nav { box-shadow:0 -10px 30px rgba(0,0,0,.2); }
  @media(max-width:640px){ .app-main{padding:18px 13px 30px!important;} .app-set-head,.app-set-row{grid-template-columns:32px minmax(68px,1fr) minmax(54px,1fr) 68px;gap:6px;padding-left:5px;padding-right:5px;} .app-set-number{width:25px;height:25px;} }
  .app-weight-control { display:flex; align-items:center; gap:2px; min-width:0; }
  .app-weight-control input { flex:1; width:1%; min-width:0; padding-left:1px; padding-right:1px; }
  .app-weight-control button { width:20px; height:34px; flex:0 0 20px; display:grid; place-items:center; border-radius:7px; background:#101810; color:#86efac; border:1px solid rgba(74,222,128,.24); }
  .app-weight-control button:hover { background:#17321f; }
  @keyframes workout-burst { 0%{transform:translate(0,0) scale(1);opacity:1} 65%{opacity:1} 100%{transform:translate(var(--tx),var(--ty)) scale(.15);opacity:0} }
  @keyframes workout-converge { 0%{transform:translate(var(--sx),var(--sy)) scale(1);opacity:1} 100%{transform:translate(0,0) scale(.1);opacity:0} }
  @keyframes workout-pop { 0%{transform:scale(.25);opacity:0} 65%{transform:scale(1.12);opacity:1} 100%{transform:scale(1);opacity:1} }
  @keyframes workout-button-burst { 0%{transform:scale(1);opacity:1;filter:brightness(1)} 22%{transform:scale(1.06);filter:brightness(1.8);box-shadow:0 0 0 10px rgba(74,222,128,.16),0 0 42px rgba(74,222,128,.65)} 55%{transform:scale(.92);opacity:.72;filter:brightness(1.4)} 100%{transform:scale(.35);opacity:0;filter:brightness(2)} }
  .workout-log-button-active { animation:workout-button-burst .62s cubic-bezier(.2,.8,.25,1) forwards!important; pointer-events:none; }
  @keyframes workout-tick { 0%{stroke-dashoffset:48;opacity:0} 100%{stroke-dashoffset:0;opacity:1} }
  @keyframes workout-cross { 0%{width:0} 100%{width:100%} }
  .workout-particle { position:absolute;left:50%;top:50%;width:7px;height:7px;border-radius:2px;background:#86efac;animation:workout-converge 950ms cubic-bezier(.2,.75,.2,1) forwards; }
  .workout-tick path { stroke-dasharray:48;stroke-dashoffset:48;animation:workout-tick .45s .42s ease-out forwards; }
  .workout-crossline { position:absolute;left:0;top:50%;height:2px;background:#86efac;width:0;animation:workout-cross .45s .5s ease-out forwards; }

  .workout-success-screen { animation: success-screen-in .55s cubic-bezier(.16,1,.3,1) both; background-image:radial-gradient(circle at 50% 10%,rgba(220,255,226,.34),transparent 35%),linear-gradient(145deg,#079447,#05652f 72%,#034b25); }
  @keyframes success-screen-in { from { opacity:0; filter:brightness(.35) saturate(.5); } to { opacity:1; filter:brightness(1) saturate(1); } }
  @keyframes success-particle { 0% { transform:translate(0,0) scale(1.5) rotate(0); opacity:0; } 12% { opacity:1; } 42% { transform:translate(var(--sx),var(--sy)) scale(1.1) rotate(220deg); opacity:1; } 100% { transform:translate(0,0) scale(.05) rotate(500deg); opacity:0; } }
  @keyframes success-tick-pop { 0% { transform:scale(.05) rotate(-35deg); opacity:0; } 65% { transform:scale(1.18) rotate(5deg); opacity:1; } 82% { transform:scale(.94); } 100% { transform:scale(1); opacity:1; } }
  @keyframes success-check-draw { to { stroke-dashoffset:0; } }
  @keyframes success-rise { from { opacity:0; transform:translateY(28px) scale(.97); } to { opacity:1; transform:translateY(0) scale(1); } }
  .workout-success-particle { position:absolute; left:50%; top:50%; width:8px; height:8px; border-radius:2px; background:#effff2; box-shadow:0 0 14px #d9ffe1; animation:success-particle 1.25s cubic-bezier(.2,.75,.2,1) both; }
  .workout-success-tick { animation:success-tick-pop .7s .18s cubic-bezier(.16,1,.3,1) both; }
  .workout-success-check { stroke-dasharray:70; stroke-dashoffset:70; animation:success-check-draw .5s .65s ease-out forwards; }
  .workout-success-heading { opacity:0; animation:success-rise .7s 1.05s cubic-bezier(.16,1,.3,1) forwards; }
  .workout-success-details { opacity:0; animation:success-rise .65s 1.35s cubic-bezier(.16,1,.3,1) forwards; }
  .workout-success-exercise { opacity:0; animation:success-rise .5s ease-out forwards; }
  .workout-success-board { opacity:0; animation:success-rise .7s 1.75s cubic-bezier(.16,1,.3,1) forwards; }
  .workout-success-button { opacity:0; animation:success-rise .6s 2.1s cubic-bezier(.16,1,.3,1) forwards; }
  @media (prefers-reduced-motion: reduce) { .workout-success-screen,.workout-success-particle,.workout-success-tick,.workout-success-check,.workout-success-heading,.workout-success-details,.workout-success-exercise,.workout-success-board,.workout-success-button { animation-duration:.01ms!important; animation-delay:0ms!important; } }

`;

/* ---------- Constants & helpers ---------- */
const EMOJIS = ["💪", "🔥", "🦍", "🐺", "🦁", "🏋️", "⚡", "🥇", "🐉", "🚀"];
const GRADS = ["from-emerald-400 to-cyan-500", "from-amber-400 to-rose-500", "from-fuchsia-500 to-indigo-500",
  "from-sky-400 to-blue-600", "from-lime-400 to-emerald-600", "from-orange-400 to-red-600"];
const SPLITS = ["Push", "Pull", "Legs", "Upper", "Lower", "Full Body", "Calisthenics", "Cardio"];
const TAGS = ["emerald", "cyan", "amber", "rose", "violet", "sky"];
const TAGCLS = { emerald: "bg-emerald-400", cyan: "bg-cyan-400", amber: "bg-amber-400", rose: "bg-rose-400", violet: "bg-violet-400", sky: "bg-sky-400" };
const EXERCISE_LIBRARY = {
  Push: [
    "Barbell Bench Press", "Dumbbell Bench Press", "Incline Barbell Press", "Incline Dumbbell Press", "Decline Bench Press",
    "Machine Chest Press", "Smith Machine Bench Press", "Push-up", "Weighted Push-up", "Chest Dip", "Cable Chest Fly",
    "Pec Deck", "Standing Overhead Press", "Seated Dumbbell Shoulder Press", "Arnold Press", "Machine Shoulder Press",
    "Dumbbell Lateral Raise", "Cable Lateral Raise", "Front Raise", "Reverse Pec Deck", "Triceps Pushdown",
    "Overhead Cable Triceps Extension", "Skull Crusher", "EZ-Bar French Press", "Close-Grip Bench Press", "Diamond Push-up"
  ],
  Pull: [
    "Conventional Deadlift", "Barbell Row", "Pendlay Row", "One-Arm Dumbbell Row", "Chest-Supported Row", "Seated Cable Row",
    "T-Bar Row", "Lat Pulldown", "Close-Grip Lat Pulldown", "Straight-Arm Pulldown", "Pull-up", "Chin-up", "Assisted Pull-up",
    "Face Pull", "Dumbbell Shrug", "Barbell Shrug", "Barbell Biceps Curl", "Dumbbell Biceps Curl", "Hammer Curl",
    "Preacher Curl", "Incline Dumbbell Curl", "Cable Curl", "Reverse Curl", "Wrist Curl", "Back Extension"
  ],
  Legs: [
    "Barbell Back Squat", "Front Squat", "Goblet Squat", "Smith Machine Squat", "Leg Press", "Hack Squat", "Bulgarian Split Squat",
    "Walking Lunge", "Reverse Lunge", "Leg Extension", "Romanian Deadlift", "Stiff-Leg Deadlift", "Lying Leg Curl",
    "Seated Leg Curl", "Nordic Curl", "Hip Thrust", "Glute Bridge", "Cable Kickback", "Standing Calf Raise",
    "Seated Calf Raise", "Adductor Machine", "Abductor Machine", "Step-up", "Sumo Deadlift"
  ]
};
const LIFTS = [...new Set(Object.values(EXERCISE_LIBRARY).flat())];
const BW_LIFTS = ["Pull-up", "Chin-up", "Assisted Pull-up", "Push-up", "Weighted Push-up", "Chest Dip", "Diamond Push-up"];
const exerciseKey = (name) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const INTENSITY = ["Light", "Moderate", "High", "Beast Mode"];
const ex = (name, sets = 3, reps = 8, weight = 20) => ({ name, sets, reps, weight, bw: BW_LIFTS.includes(name) });
const PACKS = {
  "Push / Pull / Legs": [
    { name: "Push Day", split: "Push", color: "emerald", exercises: [ex("Bench Press", 4, 6, 60), ex("Overhead Press", 3, 8, 35), ex("Incline DB Press", 3, 10, 22), ex("Tricep Pushdown", 3, 12, 25)] },
    { name: "Pull Day", split: "Pull", color: "cyan", exercises: [ex("Deadlift", 3, 5, 80), ex("Barbell Row", 4, 8, 50), ex("Lat Pulldown", 3, 10, 45), ex("Bicep Curl", 3, 12, 12)] },
    { name: "Leg Day", split: "Legs", color: "amber", exercises: [ex("Squat", 4, 6, 70), ex("Romanian Deadlift", 3, 8, 60), ex("Leg Press", 3, 12, 100), ex("Calf Raise", 4, 15, 40)] },
  ],
  "Upper / Lower": [
    { name: "Upper", split: "Upper", color: "emerald", exercises: [ex("Bench Press", 4, 6, 60), ex("Barbell Row", 4, 8, 50), ex("Overhead Press", 3, 8, 35), ex("Pull-up", 3, 8, 0)] },
    { name: "Lower", split: "Lower", color: "cyan", exercises: [ex("Squat", 4, 6, 70), ex("Romanian Deadlift", 3, 8, 60), ex("Lunge", 3, 10, 20), ex("Calf Raise", 4, 15, 40)] },
  ],
  "Classic Bro Split": [
    { name: "Chest", split: "Push", color: "rose", exercises: [ex("Bench Press", 4, 8, 60), ex("Incline DB Press", 3, 10, 22), ex("Cable Fly", 3, 12, 15)] },
    { name: "Back", split: "Pull", color: "cyan", exercises: [ex("Deadlift", 3, 5, 80), ex("Barbell Row", 4, 8, 50), ex("Lat Pulldown", 3, 10, 45)] },
    { name: "Shoulders & Arms", split: "Upper", color: "amber", exercises: [ex("Overhead Press", 4, 8, 35), ex("Lateral Raise", 3, 15, 8), ex("Bicep Curl", 3, 12, 12), ex("Tricep Pushdown", 3, 12, 25)] },
    { name: "Legs", split: "Legs", color: "emerald", exercises: [ex("Squat", 4, 8, 70), ex("Leg Press", 3, 12, 100), ex("Leg Curl", 3, 12, 30)] },
  ],
  "Calisthenics / Hybrid": [
    { name: "Calisthenics A", split: "Calisthenics", color: "violet", exercises: [ex("Pull-up", 4, 8, 0), ex("Dip", 4, 10, 0), ex("Push-up", 3, 20, 0)] },
    { name: "Hybrid B", split: "Full Body", color: "sky", exercises: [ex("Squat", 3, 8, 60), ex("Pull-up", 3, 8, 0), ex("Bench Press", 3, 8, 50)] },
  ],
};

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => iso(new Date());
const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };
const e1rm = (w, r, bw) => { const e = bw ? 70 + (+w || 0) : +w || 0; return r <= 1 ? e : e * (1 + r / 30); };
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : "0");
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const clockTime = (ms) => ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";

// FitNotes exports one row per set. Convert the CSV into the app's workout schema.
function parseCSVRows(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); if (row.some((v) => String(v).trim())) rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); if (row.some((v) => String(v).trim())) rows.push(row); }
  return rows;
}
function parseFitNotesSessions(csvText, fromDate = "2026-12-01") {
  const rows = parseCSVRows(csvText);
  if (rows.length < 2) throw new Error("The CSV appears to be empty.");
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => headers.indexOf(name.toLowerCase());
  const dateI = col("Date"), exerciseI = col("Exercise"), categoryI = col("Category");
  const weightI = col("Weight"), unitI = col("Weight Unit"), repsI = col("Reps");
  if ([dateI, exerciseI, weightI, repsI].some((i) => i < 0)) throw new Error("This doesn't look like a FitNotes export. Required columns: Date, Exercise, Weight and Reps.");
  const grouped = new Map();
  rows.slice(1).forEach((r) => {
    const date = (r[dateI] || "").trim();
    const name = (r[exerciseI] || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < fromDate || !name) return;
    const category = categoryI >= 0 ? (r[categoryI] || "Other").trim() || "Other" : "Other";
    const unit = unitI >= 0 ? (r[unitI] || "kgs").trim().toLowerCase() : "kgs";
    let weight = Number((r[weightI] || "0").trim().replace(",", "."));
    if (!Number.isFinite(weight)) weight = 0;
    if (unit === "lbs" || unit === "lb") weight *= 0.45359237;
    const reps = Math.max(0, Number((r[repsI] || "0").trim()) || 0);
    if (!grouped.has(date)) grouped.set(date, new Map());
    const byExercise = grouped.get(date);
    if (!byExercise.has(name)) byExercise.set(name, { name, category, bw: false, skipped: false, sets: [] });
    byExercise.get(name).sets.push({ w: Math.round(weight * 100) / 100, r: reps, done: true, pr: false });
  });
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, byExercise]) => {
    const exercises = [...byExercise.values()];
    const categories = [...new Set(exercises.map((e) => e.category).filter(Boolean))];
    const split = categories.includes("Legs") ? "Legs" : categories.includes("Back") ? "Pull" : categories.includes("Chest") ? "Push" : "Upper";
    const volume = exercises.reduce((sum, e) => sum + e.sets.reduce((v, st) => v + st.w * st.r, 0), 0);
    return {
      uid: null, date, title: categories.join(" + ") || "Imported workout", split,
      intensity: "Moderate", note: "Imported from FitNotes CSV. Original workout time and duration were not included in the export.",
      duration: 0, durationSeconds: 0, startedAt: null, endedAt: null, startClock: null, endClock: null,
      exercises, prs: 0, volume, importedFrom: "FitNotes",
    };
  });
}
const defaultEnd = () => { const n = new Date(); let y = n.getFullYear(); if (iso(n) > `${y}-05-10`) y++; return `${y}-05-10`; };

function liftPeaks(workouts, baselines = {}) {
  const series = {};
  [...workouts].sort((a, b) => a.date.localeCompare(b.date)).forEach((w) =>
    (w.exercises || []).forEach((e) => {
      const best = Math.max(0, ...(e.sets || []).filter((s) => s.done).map((s) => e1rm(s.w, s.r, e.bw)));
      if (best > 0) (series[e.name] ||= []).push({ date: w.date, v: best });
    }));
  return series;
}
function computeStats(uid, profile, all, allRestDays = []) {
  const mine = all.filter((w) => w.uid === uid);
  const workoutDates = new Set(mine.map((w) => w.date));
  const myRestDays = allRestDays.filter((r) => r.uid === uid && !workoutDates.has(r.date));
  const restDates = new Set(myRestDays.map((r) => r.date));
  // Only a single rest day may occur consecutively. Ignore legacy/invalid adjacent rest-day entries.
  const validRestDates = new Set([...restDates].filter((date) => !restDates.has(addDays(date, -1)) && !restDates.has(addDays(date, 1))));
  const dates = new Set([...workoutDates, ...validRestDates]);
  let streak = 0, d = today();
  if (!dates.has(d)) d = addDays(d, -1);
  while (dates.has(d)) { streak++; d = addDays(d, -1); }
  const series = liftPeaks(mine, profile?.baselines);
  const gains = Object.entries(series).map(([name, pts]) => {
    const base = +profile?.baselines?.[name] || pts[0].v;
    const peak = Math.max(...pts.map((p) => p.v));
    return base > 0 ? ((peak - base) / base) * 100 : 0;
  });
  const growth = gains.length ? gains.reduce((a, b) => a + b, 0) / gains.length : 0;
  const prs = mine.reduce((a, w) => a + (w.prs || 0), 0);
  const total = mine.length;
  const consistency = 10 * total + 4 * streak + (total >= (profile?.weeklyGoal || 3) ? 15 : 0);
  const growthScore = 5 * growth + 12 * prs;
  // Growth points remain visible as a separate stat; leaderboard rank is consistency-only.
  return { uid, profile, total, streak, growth, prs, consistency, growthScore, score: consistency, series, dates, restDates: validRestDates };
}

/* ---------- Small UI pieces ---------- */
const resizePhoto = (file, max = 192) => new Promise((res, rej) => {
  const img = new Image(), url = URL.createObjectURL(file);
  img.onload = () => {
    const sq = Math.min(img.width, img.height), c = document.createElement("canvas");
    c.width = c.height = max;
    c.getContext("2d").drawImage(img, (img.width - sq) / 2, (img.height - sq) / 2, sq, sq, 0, 0, max, max);
    URL.revokeObjectURL(url);
    res(c.toDataURL("image/jpeg", 0.82));
  };
  img.onerror = rej;
  img.src = url;
});
const Avatar = ({ p, size = "w-9 h-9", text = "text-lg" }) => p?.photo ? (
  <img src={p.photo} alt="" className={`${size} rounded-full object-cover shrink-0`} />
) : (
  <div className={`${size} ${text} rounded-full bg-gradient-to-br ${GRADS[p?.grad ?? 0]} flex items-center justify-center shrink-0`}>{p?.emoji || "💪"}</div>
);
const Card = ({ children, className = "" }) => <div className={`app-card p-4 ${className}`}>{children}</div>;
const Btn = ({ children, className = "", ...p }) => (
  <button {...p} className={`px-4 py-2.5 rounded-xl font-semibold text-sm active:scale-95 transition disabled:opacity-40 ${className}`}>{children}</button>
);
const Primary = (p) => <Btn {...p} className={`app-primary ${p.className || ""}`} />;
const Ghost = (p) => <Btn {...p} className={`app-secondary ${p.className || ""}`} />;
const Input = (p) => <input {...p} className={`app-input px-3 py-2 text-base sm:text-sm outline-none ${p.className || ""}`} />;
const Modal = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
    <div className="bg-zinc-950 border border-zinc-800 w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
      <div className="flex justify-between items-center mb-4"><h3 className="font-bold text-lg">{title}</h3><button onClick={onClose}><X size={20} /></button></div>
      {children}
    </div>
  </div>
);
const Heatmap = ({ dates }) => {
  const days = Array.from({ length: 84 }, (_, i) => addDays(today(), i - 83));
  return (
    <div className="grid grid-rows-7 grid-flow-col gap-1">
      {days.map((d) => <div key={d} title={`${d}: ${dates.has(d) ? "trained" : "rest"}`} className={`w-3 h-3 rounded-sm ${dates.has(d) ? "bg-emerald-400" : "bg-zinc-800"}`} />)}
    </div>
  );
};

/* ---------- Auth & onboarding ---------- */
function AuthScreen() {
  const [email, setEmail] = useState(""), [pw, setPw] = useState(""), [mode, setMode] = useState("in"), [err, setErr] = useState("");
  const go = async () => {
    setErr("");
    try { mode === "in" ? await signInWithEmailAndPassword(auth, email, pw) : await createUserWithEmailAndPassword(auth, email, pw); }
    catch (e) { setErr(e.message.replace("Firebase: ", "")); }
  };
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center"><img src="/logo.png" alt="Sieben" className="mx-auto h-24 w-auto" /><h1 className="text-3xl font-black mt-2">Sieben</h1><p className="text-zinc-400 text-sm">Show up. Get stronger. Beat your roommates.</p></div>
        <Input className="w-full" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input className="w-full" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
        {err && <p className="text-rose-400 text-xs">{err}</p>}
        <Primary className="w-full" onClick={go}>{mode === "in" ? "Sign in" : "Create account"}</Primary>
        <button className="w-full text-xs text-zinc-400" onClick={() => setMode(mode === "in" ? "up" : "in")}>{mode === "in" ? "New here? Create an account" : "Have an account? Sign in"}</button>
        <Ghost className="w-full" onClick={() => signInAnonymously(auth)}>Quick jump in (guest)</Ghost>
      </div>
    </div>
  );
}
function Onboarding({ uid, existing, onDone }) {
  const [p, setP] = useState(existing || { name: "", emoji: EMOJIS[0], grad: 0, weeklyGoal: 4, baselines: {} });
  const setB = (k, v) => setP({ ...p, baselines: { ...p.baselines, [k]: v === "" ? "" : +v } });
  const save = async () => {
    const baselines = Object.fromEntries(Object.entries(p.baselines).filter(([, v]) => v > 0));
    await setDoc(doc(pub("profiles"), uid), { ...p, baselines, name: p.name.trim() || "Roommate" });
    onDone?.();
  };
  return (
    <div className="space-y-4">
      <Input className="w-full" placeholder="Display name" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
      <div className="flex items-center gap-3">
        <Avatar p={p} size="w-16 h-16" text="text-3xl" />
        <div className="flex flex-wrap gap-2">
          <label className="px-4 py-2.5 rounded-xl bg-zinc-800 text-sm font-semibold cursor-pointer">Upload photo
            <input type="file" accept="image/*" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setP({ ...p, photo: await resizePhoto(f) }); }} /></label>
          {p.photo && <Ghost onClick={() => setP({ ...p, photo: "" })}>Remove photo</Ghost>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">{EMOJIS.map((e) => <button key={e} onClick={() => setP({ ...p, emoji: e })} className={`w-10 h-10 rounded-xl text-xl ${p.emoji === e ? "bg-zinc-700 ring-2 ring-emerald-400" : "bg-zinc-800"}`}>{e}</button>)}</div>
      <div className="flex gap-2">{GRADS.map((g, i) => <button key={i} onClick={() => setP({ ...p, grad: i })} className={`w-8 h-8 rounded-full bg-gradient-to-br ${g} ${p.grad === i ? "ring-2 ring-white" : ""}`} />)}</div>
      <div><label className="text-sm text-zinc-300">Weekly goal: <b className="text-emerald-400">{p.weeklyGoal}</b> sessions</label>
        <input type="range" min="1" max="7" value={p.weeklyGoal} onChange={(e) => setP({ ...p, weeklyGoal: +e.target.value })} className="w-full accent-emerald-400" /></div>
      <div><p className="text-sm text-zinc-300 mb-2">Starting 1RM in kg (optional)</p>
        <div className="grid grid-cols-3 gap-2">{["Bench Press", "Squat", "Deadlift"].map((k) => <Input key={k} type="number" placeholder={k} value={p.baselines[k] ?? ""} onChange={(e) => setB(k, e.target.value)} />)}</div></div>
      <Primary className="w-full" onClick={save}>Save profile</Primary>
    </div>
  );
}
function AccountModal({ user, profile, onClose }) {
  const [email, setEmail] = useState(""), [pw, setPw] = useState(""), [msg, setMsg] = useState("");
  const link = async () => {
    try { await linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, pw)); setMsg("Linked. Your logs are safe."); }
    catch (e) { setMsg(e.message.replace("Firebase: ", "")); }
  };
  return (
    <Modal title="Account" onClose={onClose}>
      {user.isAnonymous ? (
        <div className="space-y-3 mb-6"><p className="text-sm text-zinc-400">You're a guest. Link an email to keep your data on any device.</p>
          <Input className="w-full" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input className="w-full" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <Primary className="w-full" onClick={link}>Link email & password</Primary>{msg && <p className="text-xs text-amber-400">{msg}</p>}</div>
      ) : <p className="text-sm text-zinc-400 mb-4">Signed in as {user.email}</p>}
      <h4 className="font-semibold mb-2">Edit profile</h4>
      <Onboarding uid={user.uid} existing={profile} onDone={onClose} />
      <Ghost className="w-full mt-4 flex items-center justify-center gap-2" onClick={() => signOut(auth)}><LogOut size={16} />Sign out</Ghost>
    </Modal>
  );
}

/* ---------- Workout tab ---------- */
const Stepper = ({ label, value, step, onChange }) => (
  <div className="flex items-center gap-1">
    <button className="w-11 h-11 shrink-0 bg-zinc-800 rounded-lg" onClick={() => onChange(Math.max(0, (+value || 0) - step))}><Minus size={16} className="mx-auto" /></button>
    <div className="flex-1 min-w-0 relative">
      <Input type="number" inputMode="decimal" className="w-full h-11 text-center px-1 pb-3" value={value} onChange={(ev) => onChange(ev.target.value)} />
      <span className="absolute inset-x-0 bottom-0.5 text-center text-[9px] text-zinc-500 pointer-events-none">{label}</span>
    </div>
    <button className="w-11 h-11 shrink-0 bg-zinc-800 rounded-lg" onClick={() => onChange((+value || 0) + step)}><Plus size={16} className="mx-auto" /></button>
  </div>
);
function ExercisePicker({ uid, customExercises = [], onAdd, onClose, embedded = false }) {
  const [category, setCategory] = useState("Push");
  const [search, setSearch] = useState("");
  const [customName, setCustomName] = useState("");
  const [customCategory, setCustomCategory] = useState("Push");
  const [customBw, setCustomBw] = useState(false);
  const [saving, setSaving] = useState(false);
  const options = [...EXERCISE_LIBRARY[category], ...customExercises.filter((e) => e.category === category).map((e) => e.name)];
  const filtered = options.filter((name) => name.toLowerCase().includes(search.toLowerCase()));
  const addCustom = async () => {
    const name = customName.trim();
    if (!name || saving) return;
    const existing = [...LIFTS, ...customExercises.map((e) => e.name)].find((n) => n.toLowerCase() === name.toLowerCase());
    if (existing) {
      const saved = customExercises.find((e) => e.name.toLowerCase() === existing.toLowerCase());
      onAdd(existing, saved?.bw ?? BW_LIFTS.includes(existing));
      return;
    }
    setSaving(true);
    try {
      await setDoc(doc(priv(uid), `exercise_${exerciseKey(name)}`), { kind: "customExercise", name, category: customCategory, bw: customBw, createdAt: Date.now() });
      onAdd(name, customBw);
    } catch (err) {
      console.error("Could not save custom exercise", err);
      window.alert("Could not save this exercise. Please try again.");
    } finally { setSaving(false); }
  };
  const pickerContent = (
      <div className="space-y-4">
        {embedded && <div className="flex items-center justify-between"><p className="font-semibold">Add an exercise</p><button onClick={onClose} aria-label="Close exercise picker"><X size={18} /></button></div>}
        <Input autoFocus className="w-full" placeholder="Search exercises…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="grid grid-cols-3 gap-2">{["Push", "Pull", "Legs"].map((cat) => <button key={cat} onClick={() => setCategory(cat)} className={`rounded-lg py-2.5 text-sm font-semibold ${category === cat ? "bg-[#12351f] text-[#86efac] border border-[#28613a]" : "bg-white/[0.06] text-zinc-400"}`}>{cat}</button>)}</div>
        <div className="max-h-56 overflow-y-auto divide-y divide-white/[.06] rounded-xl border border-white/[.07]">{filtered.map((name) => <button key={name} onClick={() => onAdd(name, BW_LIFTS.includes(name) || !!customExercises.find((e) => e.name === name)?.bw)} className="w-full text-left px-3 py-3 text-sm flex items-center justify-between hover:bg-white/[.05]"><span>{name}</span><Plus size={15} className="text-emerald-300" /></button>)}{!filtered.length && <p className="p-4 text-sm app-muted">No matching exercises in {category}.</p>}</div>
        <div className="border-t border-white/10 pt-4 space-y-3">
          <div><p className="font-semibold text-sm">Create custom exercise</p><p className="text-xs app-muted mt-1">Saved to your account and available in workouts and templates.</p></div>
          <Input className="w-full" placeholder="Exercise name" value={customName} onChange={(e) => setCustomName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCustom(); }} />
          <div className="grid grid-cols-3 gap-2">{["Push", "Pull", "Legs"].map((cat) => <button key={cat} onClick={() => setCustomCategory(cat)} className={`rounded-lg py-2 text-xs font-semibold ${customCategory === cat ? "bg-[#12351f] text-[#86efac] border border-[#28613a]" : "bg-white/[.06] text-zinc-400"}`}>{cat}</button>)}</div>
          <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={customBw} onChange={(e) => setCustomBw(e.target.checked)} className="accent-emerald-300" /> Bodyweight exercise</label>
          <Primary className="w-full" disabled={!customName.trim() || saving} onClick={addCustom}>{saving ? "Saving…" : "Save & add exercise"}</Primary>
        </div>
      </div>
  );
  return embedded ? <div className="rounded-xl border border-white/10 bg-[#0b140e] p-3">{pickerContent}</div> : <Modal title="Add exercise" onClose={onClose}>{pickerContent}</Modal>;
}

function WorkoutTab({ uid, templates, customExercises = [], workouts, leaderboardRows = [], initialDate, initialTemplate, initialFreestyle = false, initialWorkout, recoveryDraft, onDraftRecovered, isActive = true, onTemplateStarted, onEditComplete, profile, onPauseChange }) {
  const [date, setDate] = useState(initialDate || today());
  const [session, setSession] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [clockNow, setClockNow] = useState(Date.now());
  const [rest, setRest] = useState({ preset: 90, left: 0 });
  const [wrap, setWrap] = useState(false);
  const [celebration, setCelebration] = useState(null);
  const [exercisePicker, setExercisePicker] = useState(false);
  const [setFeedback, setSetFeedback] = useState({});
  const [exerciseFeedback, setExerciseFeedback] = useState({});
  const [draftHydrating, setDraftHydrating] = useState(!!recoveryDraft);
  useEffect(() => { if (initialDate) setDate(initialDate); }, [initialDate]);
  useEffect(() => {
    if (!recoveryDraft?.session) return;
    const recovered = recoveryDraft.session;
    setSession(recovered);
    setEditingId(null);
    setDate(recovered.date || today());
    setClockNow(Date.now());
    setElapsed(Math.max(0, Math.floor((Date.now() - (recovered.startedAt || Date.now()) - (recovered.pausedSeconds || 0) * 1000) / 1000)));
    onPauseChange?.(true);
    setDraftHydrating(false);
    onDraftRecovered?.();
  }, [recoveryDraft]);
  useEffect(() => {
    if (draftHydrating || !session || editingId) return;
    const persist = () => localPut("drafts", uid, { session, savedAt: Date.now() }).catch((err) => console.error("Workout draft could not be saved locally", err));
    const timer = setTimeout(persist, 100);
    const checkpoint = setInterval(persist, 5000);
    window.addEventListener("pagehide", persist);
    return () => { clearTimeout(timer); clearInterval(checkpoint); window.removeEventListener("pagehide", persist); };
  }, [session, uid, editingId, draftHydrating]);
  useEffect(() => {
    if (!session || editingId || !session.startedAt || session.endedAt || session.pausedAt) return;
    const t = setInterval(() => {
      const now = Date.now();
      setClockNow(now);
      setElapsed(Math.max(0, Math.floor((now - session.startedAt - (session.pausedSeconds || 0) * 1000) / 1000)));
      setRest((r) => (r.left > 0 ? { ...r, left: r.left - 1 } : r));
    }, 1000);
    return () => clearInterval(t);
  }, [!!session, editingId, session?.startedAt, session?.endedAt, session?.pausedAt, session?.pausedSeconds]);



  const pauseWorkout = () => {
    if (!session || session.pausedAt || editingId) return;
    const now = Date.now();
    setElapsed(Math.max(0, Math.floor((now - session.startedAt - (session.pausedSeconds || 0) * 1000) / 1000)));
    setSession((old) => old ? { ...old, pausedAt: now } : old);
    onPauseChange?.(true);
  };
  const resumeWorkout = () => {
    if (!session?.pausedAt) return;
    const pausedFor = Math.max(0, Math.floor((Date.now() - session.pausedAt) / 1000));
    setSession((old) => old ? { ...old, pausedAt: null, pausedSeconds: (old.pausedSeconds || 0) + pausedFor } : old);
    onPauseChange?.(false);
  };
  useEffect(() => {
    if (!isActive && session && !editingId && !session.pausedAt && !session.endedAt) pauseWorkout();
  }, [isActive, !!session, session?.pausedAt, session?.endedAt, editingId]);

  const history = useMemo(() => workouts.filter((w) => w.uid === uid), [workouts, uid]);
  const histBest = (name) => Math.max(0, ...history.flatMap((w) => (w.exercises || []).filter((e) => e.name === name).flatMap((e) => (e.sets || []).filter((set) => set.done).map((set) => +set.w || 0))));

  const start = (t) => {
    if (session && !editingId) {
      if (!session.pausedAt) pauseWorkout();
      window.alert("You already have a workout in progress. Resume it or discard it before starting another.");
      return;
    }
    setEditingId(null);
    onPauseChange?.(false);
    const startedAt = Date.now();
    setElapsed(0);
    setClockNow(startedAt);
    setSession({
      startedAt, endedAt: null, pausedAt: null, pausedSeconds: 0,
      tplId: t?.id || null, title: t?.name || "Freestyle Session", split: t?.split || "Freestyle", date,
      exercises: (t?.exercises || []).map((e) => ({ name: e.name, bw: !!e.bw, skipped: false,
        sets: Array.from({ length: e.sets }, () => ({ w: e.weight, r: e.reps, done: false, pr: false })) })),
    });
  };
  useEffect(() => {
    if (!initialWorkout) return;
    setEditingId(initialWorkout.id);
    setDate(initialWorkout.date);
    const savedSeconds = Math.max(0, +(initialWorkout.durationSeconds || ((initialWorkout.duration || 0) * 60)));
    setElapsed(savedSeconds);
    setClockNow(Date.now());
    setSession({
      startedAt: initialWorkout.startedAt || null, endedAt: initialWorkout.endedAt || null, durationSeconds: savedSeconds,
      tplId: null, title: initialWorkout.title || "Workout", split: initialWorkout.split || "Freestyle", date: initialWorkout.date,
      intensity: initialWorkout.intensity || "Moderate", note: initialWorkout.note || "", duration: initialWorkout.duration || 0,
      exercises: (initialWorkout.exercises || []).map((e) => ({ ...e, skipped: false,
        sets: (e.sets || []).map((set) => ({ ...set, done: true, pr: !!set.pr })) })),
    });
  }, [initialWorkout]);
  useEffect(() => {
    if (initialTemplate && !initialWorkout) { start(initialTemplate); onTemplateStarted?.(); }
    else if (initialFreestyle && !initialWorkout) { start(null); onTemplateStarted?.(); }
  }, [initialTemplate, initialFreestyle, initialWorkout]);
  const upd = (ei, si, patch) => setSession((s) => {
    const exs = s.exercises.map((e, i) => i !== ei ? e : { ...e, sets: e.sets.map((st, j) => {
      if (j !== si) return st;
      const n = { ...st, ...patch };
      if ("done" in patch && patch.done) {
        const mine = Math.max(0, ...e.sets.filter((x, k) => k !== si && x.pr).map((x) => +x.w || 0));
        n.pr = (+n.w || 0) > Math.max(histBest(e.name), mine) && histBest(e.name) > 0;
        setRest((r) => ({ ...r, left: r.preset }));
      }
      if (patch.done === false) n.pr = false;
      return n;
    }) });
    return { ...s, exercises: exs };
  });
  const logSet = (ei, si, currentSet) => {
    const exercise = session?.exercises?.[ei];
    if (!exercise) return;
    const nextDone = !currentSet.done;
    const setKey = `${ei}-${si}`;
    setSetFeedback((old) => ({ ...old, [setKey]: (old[setKey] || 0) + 1 }));
    if (nextDone && exercise.sets.every((st, index) => index === si || st.done)) {
      const historicalBest = histBest(exercise.name);
      const isNewPR = historicalBest > 0 && (+currentSet.w || 0) > historicalBest;
      const hasPR = isNewPR || exercise.sets.some((st) => st.pr);
      setExerciseFeedback((old) => ({ ...old, [ei]: { count: (old[ei]?.count || 0) + 1, pr: hasPR } }));
    }
    upd(ei, si, { done: nextDone });
  };
  const setEx = (ei, patch) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => (i === ei ? { ...e, ...patch } : e)) }));
  const removeEx = (ei) => {
    const exercise = session?.exercises?.[ei];
    if (!exercise || !window.confirm(`Delete ${exercise.name} from this workout?`)) return;
    setSession((s) => s ? { ...s, exercises: s.exercises.filter((_, i) => i !== ei) } : s);
    setExerciseFeedback((old) => { const next = {}; Object.entries(old).forEach(([k, v]) => { const index = +k; if (index < ei) next[index] = v; else if (index > ei) next[index - 1] = v; }); return next; });
  };
  const addSet = (ei) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => { if (i !== ei) return e; const l = e.sets[e.sets.length - 1] || { w: 20, r: 8 }; return { ...e, sets: [...e.sets, { w: l.w, r: l.r, done: false, pr: false }] }; }) }));
  const delSet = (ei) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => (i === ei ? { ...e, sets: e.sets.slice(0, -1) } : e)) }));
  const addEx = (name, bw = BW_LIFTS.includes(name)) => {
    if (!name) return;
    setSession((s) => ({ ...s, exercises: [...s.exercises, { name, bw, skipped: false, sets: [{ w: 20, r: 8, done: false, pr: false }] }] }));
    setExercisePicker(false);
    setExerciseSearch("");
  };

  const totalSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.length, 0) || 0;
  const doneSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.filter((s) => s.done).length, 0) || 0;

  const playCompletionSound = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + i * 0.075);
        gain.gain.setValueAtTime(0.0001, now + i * 0.075);
        gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.075 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.075 + 0.28);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(now + i * 0.075); osc.stop(now + i * 0.075 + 0.3);
      });
      setTimeout(() => ctx.close().catch(() => {}), 800);
    } catch (e) { console.warn("Completion sound unavailable", e); }
  };
  const finish = async ({ intensity, note, saveTpl }) => {
    const exercises = session.exercises.filter((e) => !e.skipped && e.sets.some((s) => s.done))
      .map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) }));
    const prs = exercises.filter((e) => e.sets.some((s) => s.pr)).length;
    const volume = exercises.reduce((a, e) => a + e.sets.reduce((b, s) => b + (+s.w || 0) * (+s.r || 0), 0), 0);
    const endedAt = editingId ? (session.endedAt || null) : (session.endedAt || Date.now());
    const startedAt = session.startedAt || (editingId ? null : endedAt);
    const pausedMs = (session.pausedSeconds || 0) * 1000 + (session.pausedAt ? Math.max(0, endedAt - session.pausedAt) : 0);
    const durationSeconds = editingId ? Math.max(0, +(session.durationSeconds || ((session.duration || 0) * 60))) : Math.max(0, Math.floor((endedAt - startedAt - pausedMs) / 1000));
    const duration = Math.round(durationSeconds / 60);
    const clientSaveId = `${uid}_${session.date}_${startedAt || Date.now()}`;
    const workoutData = { uid, date: session.date, title: session.title, split: session.split, intensity, note, duration, durationSeconds, startedAt, endedAt, startClock: clockTime(startedAt), endClock: clockTime(endedAt), exercises, prs, volume, clientSaveId };
    const completedSummary = { title: session.title, exercises: exercises.map((e) => ({ name: e.name, sets: e.sets.map((st) => ({ reps: +st.r || 0, weight: +st.w || 0 })) })) };
    if (!editingId && workouts.some((w) => w.uid === uid && w.date === session.date)) return false;

    const key = `${uid}:${editingId ? `edit:${editingId}:${Date.now()}` : `workout:${session.date}`}`;
    const templateExercises = saveTpl && session.tplId ? session.exercises.filter((e) => !e.skipped).map((e) => ({ name: e.name, bw: e.bw, sets: e.sets.length, reps: +e.sets[0]?.r || 8, weight: +e.sets[0]?.w || 0 })) : null;
    const outboxItem = { uid, key, workoutData, editingId: editingId || null, templateId: templateExercises ? session.tplId : null, templateExercises };

    // Commit the finished snapshot to local IndexedDB first. The UI can celebrate
    // immediately; Firebase sync is deliberately moved off the critical path.
    await localPut("outbox", key, outboxItem);
    await localDelete("drafts", uid);
    setCelebration({ ...completedSummary, uid, leaderboardRows, syncState: "pending", syncKey: key });
    setSession(null); setWrap(false); setEditingId(null); onPauseChange?.(false); onEditComplete?.();

    syncWorkoutOutboxItem(outboxItem).then(() => {
      setCelebration((current) => current?.syncKey === key ? { ...current, syncState: "synced" } : current);
    }).catch((err) => {
      console.error("Workout saved locally; Firebase sync is pending", err);
      setCelebration((current) => current?.syncKey === key ? { ...current, syncState: "pending", syncError: err?.message || "Waiting for connection" } : current);
    });
    return true;
  };

  if (!session) return (
    <div className="space-y-5 max-w-3xl mx-auto">
      <div className="flex items-end justify-between"><div><p className="app-kicker">{new Date(date + "T00:00:00").toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"})}</p><h1 className="app-title text-2xl font-bold mt-1">Ready to train?</h1></div><button className="text-xs app-muted underline" onClick={() => setDate(today())}>Today</button></div>
      <button onClick={() => start(null)} className="w-full rounded-2xl bg-[#101810] hover:bg-[#17251a] p-5 text-left text-[#86efac] border border-[#28613a] flex items-center justify-between transition"><span><b className="block text-lg font-bold">Start workout</b><span className="text-sm opacity-70">Start with a blank session</span></span><span className="w-11 h-11 rounded-full bg-black/10 grid place-items-center"><Play size={20}/></span></button>
      <div className="flex items-center gap-3"><span className="text-xs app-muted">Workout date</span><Input type="date" className="max-w-[170px]" value={date} onChange={(e) => setDate(e.target.value)} /></div>
      <div><div className="flex items-end justify-between mb-3"><div><p className="app-kicker">Quick start</p><h2 className="text-lg font-bold mt-1">Your routines</h2></div><span className="app-muted text-xs">{templates.length}</span></div>
        {templates.length === 0 ? <Card><p className="text-sm app-muted">No routines yet. Add a starter pack in Templates to get one-tap workouts.</p></Card> : <div className="grid sm:grid-cols-2 gap-3">{templates.map((t) => <Card key={t.id} className="flex flex-col"><div className="flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color] || 'bg-emerald-400'}`} /><span className="text-[10px] app-muted uppercase tracking-wider font-bold">{t.split}</span></div><b className="text-lg mt-2">{t.name}</b><p className="app-muted text-xs mt-1 mb-4">{t.exercises.length} exercises · {t.exercises.reduce((n,e)=>n+(+e.sets||0),0)} sets</p><Primary className="w-full mt-auto flex items-center justify-center gap-2" onClick={() => start(t)}><Play size={15}/> Start workout</Primary></Card>)}</div>}
      </div>
      {celebration && <WorkoutCelebration summary={celebration} leaderboardRows={leaderboardRows} onClose={() => setCelebration(null)} />}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="sticky top-14 z-30 bg-[#070d09]/95 backdrop-blur-xl border-b border-white/5 pb-3 pt-2 space-y-3">
        {editingId && <div className="text-xs font-bold text-amber-400">Editing previous workout · {session.date}</div>}
        <div className="flex items-center gap-3">
          <div className="flex-1 min-w-0"><p className="app-kicker">{editingId ? "Editing session" : "Live workout"}</p><Input className="w-full font-bold mt-1" value={session.title} onChange={(e) => setSession({ ...session, title: e.target.value })} /></div>
          <div className="text-right"><span className="block font-mono text-[#86efac]">{mmss(elapsed)}</span><span className="block text-[10px] text-zinc-500">Started {clockTime(session.startedAt)} · {session.pausedAt ? "Paused" : `Now ${clockTime(clockNow)}`}</span>
            {!editingId && <button onClick={session.pausedAt ? resumeWorkout : pauseWorkout} className={`mt-1 rounded-lg px-3 py-1.5 text-xs font-bold border ${session.pausedAt ? "bg-emerald-300 text-[#07140b] border-emerald-200" : "bg-white/[.06] text-amber-200 border-white/10"}`}>{session.pausedAt ? "▶ Resume" : "Ⅱ Pause"}</button>}
          </div>
        </div>
        {session.pausedAt && <div className="rounded-xl border border-amber-300/25 bg-amber-300/[.08] px-3 py-2 text-xs text-amber-100 flex items-center justify-between"><span>Workout paused · Your progress is safe while you browse.</span><button onClick={resumeWorkout} className="font-bold underline">Resume workout</button></div>}
        <div className="flex items-center gap-3 text-xs text-zinc-400">
          <span>{doneSets}/{totalSets} sets</span>
          <div className="flex-1 h-2 bg-zinc-800 rounded-full overflow-hidden"><div className="h-full bg-gradient-to-r from-emerald-400 to-cyan-400" style={{ width: `${totalSets ? (doneSets / totalSets) * 100 : 0}%` }} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs"><Timer size={14} className="text-amber-400" />
          {[60, 90, 120].map((p) => <button key={p} onClick={() => setRest({ preset: p, left: 0 })} className={`px-2 py-1 rounded-md ${rest.preset === p ? "bg-amber-400 text-zinc-950" : "bg-zinc-800"}`}>{p}s</button>)}
          <span className="font-mono text-amber-400 ml-auto">{rest.left > 0 ? `Rest ${mmss(rest.left)}` : "Ready"}</span>
          <button className="text-zinc-400 underline" onClick={() => setRest({ ...rest, left: 0 })}>reset</button></div>
      </div>
      {session.exercises.map((e, ei) => {
        const prevWorkout = [...history].filter((w) => w.date < session.date).sort((a,b) => b.date.localeCompare(a.date)).find((w) => (w.exercises || []).some((x) => x.name === e.name));
        const prevEx = prevWorkout?.exercises?.find((x) => x.name === e.name);
        const prevSets = prevEx?.sets || [];
        const exerciseComplete = !e.skipped && e.sets.length > 0 && e.sets.every((st) => st.done);
        const exerciseHasPR = exerciseComplete && e.sets.some((st) => st.pr);
        return (
        <div key={`${ei}-${exerciseFeedback[ei]?.count || 0}`} className={`app-exercise ${e.skipped ? "opacity-45" : ""} ${exerciseComplete ? `exercise-complete ${exerciseHasPR ? "exercise-complete-pr" : ""}` : ""} ${exerciseFeedback[ei]?.count ? `exercise-feedback ${exerciseFeedback[ei].pr ? "exercise-complete-pr" : ""}` : ""}`}>
          <div className="p-4 pb-3"><div className="flex flex-wrap items-center gap-2 mb-1"><b className="flex-1 min-w-[8rem] text-base">{e.name}</b>
            <button onClick={() => setEx(ei, { bw: !e.bw })} className="text-xs px-2 py-1 rounded-md bg-zinc-800">{e.bw ? "Bodyweight ✓" : "BW?"}</button>
            <button onClick={() => setEx(ei, { skipped: !e.skipped })} className="text-xs px-2 py-1 rounded-md bg-zinc-800">{e.skipped ? "Unskip" : "Skip"}</button>
            <button onClick={() => removeEx(ei)} aria-label={`Delete ${e.name} from workout`} title="Delete exercise" className="text-xs p-2 rounded-md bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"><Trash2 size={15}/></button></div>
          <p className="text-xs text-amber-300 mt-2">Best: {histBest(e.name) > 0 ? `${fmt(histBest(e.name))} kg` : "No PR yet"}<span className="text-white/30"> · </span><span className="text-zinc-500">Previous: {prevSets.length ? prevSets.map((x)=>`${x.w}×${x.r}`).join(' / ') : '—'}</span></p></div>
          {!e.skipped && <div className="px-3 pb-3"><div className="app-set-head"><span>Set</span><span>kg</span><span>Reps</span><span className="text-right">Done</span></div>
            {e.sets.map((s, si) => (
              <div key={`${si}-${setFeedback[`${ei}-${si}`] || 0}`} className={`app-set-row ${setFeedback[`${ei}-${si}`] ? "set-row-feedback" : ""}`}>
                <span className="app-set-number">{si + 1}</span>
                <div className="app-stepper app-weight-control"><button aria-label="Decrease weight by 0.5 kg" onClick={() => upd(ei, si, { w: Math.max(0, Math.round(((+s.w || 0) - 0.5) * 10) / 10) })}><Minus size={11}/></button><input aria-label={`Set ${si+1} weight`} type="number" inputMode="decimal" step="0.5" value={s.w} onChange={(ev)=>upd(ei,si,{w:+ev.target.value})}/><button aria-label="Increase weight by 0.5 kg" onClick={() => upd(ei, si, { w: Math.round(((+s.w || 0) + 0.5) * 10) / 10 })}><Plus size={11}/></button></div>
                <div className="app-stepper"><input aria-label={`Set ${si+1} reps`} type="number" inputMode="numeric" value={s.r} onChange={(ev)=>upd(ei,si,{r:+ev.target.value})}/></div>
                <button onClick={() => logSet(ei, si, s)} className={`h-9 rounded-lg flex items-center justify-center gap-1 text-xs font-bold ${s.done ? "app-done set-log-success" : "bg-[#101810] text-[#86efac] border border-[#245b37]"}`}><Check size={14}/>{s.done ? "Done" : "Log"}</button>
                {s.pr && <span className="col-span-4 text-[10px] text-amber-300 font-bold pl-1">★ NEW PERSONAL RECORD</span>}
              </div>
            ))}
            <div className="flex gap-2 mt-3"><Ghost onClick={() => addSet(ei)} className="!py-1.5 text-xs">+ Add set</Ghost><Ghost onClick={() => delSet(ei)} className="!py-1.5 text-xs">− Remove set</Ghost></div></div>}
        </div>
      ); })}
      <button onClick={() => setExercisePicker(true)} className="w-full rounded-xl border border-dashed border-emerald-300/30 bg-emerald-300/[0.04] p-4 flex items-center justify-center gap-2 text-sm font-semibold text-emerald-200 hover:bg-emerald-300/[0.08]"><Plus size={17}/> Add exercise</button>
      <div className="sticky bottom-3 flex gap-2 rounded-2xl border border-white/10 bg-[#0b140e]/95 backdrop-blur-xl p-2"><Ghost className="flex-1" onClick={() => { localDelete("drafts", uid); setSession(null); setEditingId(null); onPauseChange?.(false); onEditComplete?.(); }}>Discard</Ghost><Primary className="flex-[2]" onClick={() => { const endedAt = Date.now(); setClockNow(endedAt); setSession((s) => ({ ...s, endedAt })); setWrap(true); }}>Finish workout</Primary></div>
      {exercisePicker && <ExercisePicker uid={uid} customExercises={customExercises} onClose={() => setExercisePicker(false)} onAdd={(name, bw) => { addEx(name, bw); setExercisePicker(false); }} />}
      {wrap && <Wrap secs={elapsed} startedAt={session.startedAt} pausedAt={session.pausedAt} pausedSeconds={session.pausedSeconds || 0} editing={!!editingId} savedEndedAt={session.endedAt} canSave={!!session.tplId} onClose={() => { if (!editingId) setSession((s) => ({ ...s, endedAt: null })); setWrap(false); }} onLogStart={playCompletionSound} onSave={finish} />}
      {celebration && <WorkoutCelebration summary={celebration} leaderboardRows={leaderboardRows} onClose={() => setCelebration(null)} />}
    </div>
  );
}
function WorkoutCelebration({ summary, leaderboardRows = [], onClose }) {
  const particles = Array.from({ length: 44 }, (_, i) => {
    const angle = (Math.PI * 2 * i) / 44;
    const distance = 130 + (i % 5) * 28;
    return { i, sx: `${Math.cos(angle) * distance}px`, sy: `${Math.sin(angle) * distance}px`, delay: `${(i % 11) * 22}ms` };
  });
  const board = [...leaderboardRows].sort((a, b) => b.consistency - a.consistency);
  const myRow = board.find((r) => r.uid === summary.uid);
  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-[#07843f] text-[#061b0e] workout-success-screen">
      <div className="min-h-full w-full flex flex-col items-center justify-start px-4 py-8 sm:py-12">
        <div className="relative mx-auto w-56 h-48 flex items-center justify-center shrink-0">
          {particles.map((p) => <span key={p.i} className="workout-success-particle" style={{ "--sx": p.sx, "--sy": p.sy, animationDelay: p.delay }} />)}
          <div className="relative z-10 w-28 h-28 rounded-full bg-[#eaffef] shadow-[0_0_0_14px_rgba(234,255,239,.13),0_0_90px_rgba(234,255,239,.7)] flex items-center justify-center workout-success-tick">
            <svg viewBox="0 0 64 64" className="w-16 h-16" fill="none"><path d="M12 33L26 47L53 17" stroke="#07843f" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" className="workout-success-check" /></svg>
          </div>
        </div>
        <div className="text-center workout-success-heading">
          <p className="text-xs font-black tracking-[.32em] uppercase text-white/75">{summary.syncState === "synced" ? "Session synced successfully" : "Saved on this device · Syncing to cloud"}</p>
          <h2 className="text-4xl sm:text-6xl font-black tracking-[-.06em] text-white mt-2">WORKOUT COMPLETE</h2>
          <p className="text-sm text-white/75 mt-2">You showed up. You put in the work.</p>
        </div>
        <div className="w-full max-w-xl mt-8 rounded-3xl bg-[#071b0e] text-white border border-white/15 shadow-2xl p-4 sm:p-6 workout-success-details">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3 mb-3">
            <div><p className="text-[10px] uppercase tracking-[.24em] text-emerald-300 font-black">Workout name</p><h3 className="text-xl font-black mt-1">{summary.title}</h3></div>
            <span className="rounded-full bg-emerald-300/15 text-emerald-200 px-3 py-1 text-xs font-bold">{summary.syncState === "synced" ? "✓ Synced" : "◌ Syncing"}</span>
          </div>
          <p className="text-[10px] uppercase tracking-[.24em] text-emerald-300 font-black mb-3">Exercises completed</p>
          <div className="space-y-2">
            {summary.exercises.map((e, i) => {
              const reps = [...new Set(e.sets.map((st) => st.reps))].join(", ");
              return <div key={`${e.name}-${i}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 items-center rounded-xl bg-white/[.055] px-3 py-3 text-xs sm:text-sm workout-success-exercise" style={{ animationDelay: `${1.55 + i * .12}s` }}>
                <span className="font-bold line-through decoration-emerald-300 decoration-2 text-white/65">{e.name}</span>
                <span className="text-emerald-100 whitespace-nowrap">reps: {reps || 0}</span>
                <span className="text-emerald-300 font-bold whitespace-nowrap">sets: {e.sets.length}</span>
              </div>;
            })}
            {!summary.exercises.length && <p className="text-sm text-white/60">No completed sets were logged.</p>}
          </div>
        </div>
        <div className="w-full max-w-3xl mt-5 rounded-3xl bg-[#071b0e] text-white border border-white/15 shadow-2xl p-4 sm:p-6 workout-success-board">
          <div className="flex items-end justify-between gap-3 mb-4"><div><p className="text-[10px] uppercase tracking-[.24em] text-emerald-300 font-black">Live leaderboard</p><h3 className="text-xl sm:text-2xl font-black mt-1">Your points, your climb.</h3></div><div className="text-right"><div className="text-2xl font-black text-emerald-300">{fmt(myRow?.consistency || 0)}</div><p className="text-[10px] text-white/50">your current points</p></div></div>
          {board.length ? <div className="h-64 sm:h-80 w-full"><ResponsiveContainer width="100%" height="100%"><BarChart data={board} margin={{ top: 12, right: 8, left: -18, bottom: 8 }}>
            <XAxis dataKey="profile.name" tick={{ fill: "#c4d9ca", fontSize: 10 }} interval={0} angle={-18} textAnchor="end" height={48} />
            <YAxis tick={{ fill: "#9bb4a2", fontSize: 10 }} />
            <Tooltip contentStyle={{ background: "#102b19", border: "1px solid #28613a", borderRadius: 12, color: "#fff" }} formatter={(v) => [`${fmt(v)} pts`, "Consistency"]} labelFormatter={(label) => label} />
            <Bar dataKey="consistency" radius={[7, 7, 0, 0]} animationDuration={1800} animationEasing="ease-out">
              {board.map((r) => <Cell key={r.uid} fill={r.uid === summary.uid ? "#86efac" : "#287a48"} stroke={r.uid === summary.uid ? "#eaffef" : "none"} strokeWidth={2} />)}
            </Bar>
          </BarChart></ResponsiveContainer></div> : <p className="text-sm text-white/55">Leaderboard scores will appear here once profiles are available.</p>}
          <p className="text-[11px] text-white/45 mt-2">The chart refreshes automatically as the leaderboard receives your saved workout.</p>
        </div>
        <button className="mt-6 rounded-xl bg-[#eaffef] text-[#075b2c] font-black px-7 py-3 shadow-lg hover:scale-[1.03] transition workout-success-button" onClick={onClose}>BACK TO DASHBOARD</button>
      </div>
    </div>
  );
}

function Wrap({ secs, startedAt, pausedAt, pausedSeconds = 0, editing, savedEndedAt, canSave, onClose, onLogStart, onSave }) {
  const [intensity, setI] = useState("Moderate"), [note, setNote] = useState(""), [saveTpl, setSaveTpl] = useState(true), [logging, setLogging] = useState(false), [saveError, setSaveError] = useState("");
  const handleLog = async () => {
    if (logging) return;
    setLogging(true); setSaveError("");
    onLogStart?.();
    try {
      const saved = await onSave({ intensity, note, saveTpl: canSave && saveTpl });
      if (saved === false) {
        setSaveError("A workout is already logged for this date. Choose another date or edit the existing workout.");
        setLogging(false);
      }
    } catch (err) {
      console.error("Workout save failed", err);
      setSaveError(err?.message ? `Could not save workout: ${err.message}` : "Could not save workout. Check your connection and try again.");
      setLogging(false);
    }
  };
  const endedAt = savedEndedAt || (editing ? null : Date.now());
  const pausedMs = pausedSeconds * 1000 + (pausedAt && endedAt ? Math.max(0, endedAt - pausedAt) : 0);
  const durationSeconds = editing ? secs : Math.max(0, Math.floor((endedAt - (startedAt || endedAt) - pausedMs) / 1000));
  return (
    <Modal title="Wrap up" onClose={onClose}>
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-[#0b140e] p-3 space-y-2"><div className="flex justify-between text-sm"><span className="text-zinc-400">Started</span><b className="text-[#86efac]">{clockTime(startedAt)}</b></div><div className="flex justify-between text-sm"><span className="text-zinc-400">Ended</span><b className="text-[#86efac]">{editing ? clockTime(savedEndedAt) : clockTime(endedAt)}</b></div><div className="flex justify-between text-sm border-t border-white/10 pt-2"><span className="text-zinc-400">Workout duration</span><b className="font-mono text-[#86efac]">{mmss(durationSeconds)}</b></div></div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{INTENSITY.map((i) => <button key={i} onClick={() => setI(i)} className={`py-2 rounded-lg text-xs ${intensity === i ? "bg-[#101810] text-[#86efac] border border-[#28613a] font-bold" : "bg-zinc-800"}`}>{i}</button>)}</div>
        <Input className="w-full" placeholder="Note for the feed (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        {canSave && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={saveTpl} onChange={(e) => setSaveTpl(e.target.checked)} className="accent-emerald-400" />Save changes back to template</label>}
        {saveError && <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{saveError}</p>}
        <Primary disabled={logging} className={`w-full ${logging ? "workout-log-button-active" : "workout-log-button"}`} onClick={handleLog}>{logging ? "Saving workout…" : "Log workout"}</Primary>
      </div>
    </Modal>
  );
}


/* ---------- Profile dashboard ---------- */
const PROFILE_QUOTES = [
  "There are no accidents except you",
  "You are a mistake",
  "BIG MOOSCLES",
  "To confuse your enemy you must confuse yourself",
  "EYYY MODDRIIIII, MOOODDRIII NEEEEE",
  "Fireeeeuhhhhh Fireeeeuhhhhh Fireeeuhhhhh",
  "Workout panra",
  "Lift those big weights big man",
  ":)",
  "Its not over until you win",
];
function ProfileTab({ me, profile, workouts, rows, crown, templates, onDeploy, onProfile }) {
  const [quote] = useState(() => PROFILE_QUOTES[Math.floor(Math.random() * PROFILE_QUOTES.length)]);
  const [startDate, setStartDate] = useState(today());
  const [chooseStart, setChooseStart] = useState(false);
  const mine = workouts.filter((w) => w.uid === me.uid).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
  const last = mine[0];
  const ranked = [...rows].sort((a, b) => b.consistency - a.consistency);
  const rank = Math.max(1, ranked.findIndex((r) => r.uid === me.uid) + 1);
  const isLeader = rank === 1 && (me.consistency || 0) > 0;
  const displayDate = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const startFreestyle = () => { setChooseStart(false); onDeploy(null, startDate); };
  const startTemplate = (t) => { setChooseStart(false); onDeploy(t, startDate); };
  const sessionRow = (w) => (
    <div key={w.id} className="app-card px-4 py-3 flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-emerald-300/10 grid place-items-center text-emerald-200"><Dumbbell size={17}/></div>
      <div className="min-w-0 flex-1"><b className="block truncate text-sm">{w.title || 'Workout'}</b><p className="app-muted text-xs mt-1">{new Date(w.date + 'T00:00:00').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'})} · {w.exercises?.length || 0} exercises · {w.duration || 0} min{w.startClock && w.endClock ? ` · ${w.startClock}–${w.endClock}` : ''}</p></div>
      <span className="text-xs text-emerald-200 font-semibold whitespace-nowrap">{fmt(w.volume || 0)} kg</span>
    </div>
  );
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <header className="pt-2 space-y-2">
        <p className="text-sm app-muted">{displayDate}</p>
        <p className="text-xl sm:text-2xl font-extrabold tracking-tight text-[#86efac]">“{quote}”</p>
      </header>

      <section className="app-card p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <Avatar p={profile} size="w-14 h-14" text="text-2xl"/>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-black truncate">{profile.name}</h1>
            <button className="text-sm text-emerald-200 font-semibold mt-1" onClick={() => onProfile(me.uid)}>
              {isLeader ? (crown.title || 'Leaderboard Champion') : `#${rank} on the leaderboard`}
              {isLeader && <span className="ml-2 text-amber-300">♛</span>}
            </button>
          </div>
          <div className="text-right">
            <p className="app-muted text-[10px] uppercase tracking-wider font-bold">Total sessions</p>
            <div className="flex items-center justify-end gap-1.5 mt-1">
              {me.streak > 0 && <Flame size={22} className="text-orange-400 fill-orange-400"/>}
              <span className="text-3xl font-black tabular-nums">{me.total || mine.length}</span>
              {me.streak > 0 && <span className="text-sm font-bold text-orange-300">{me.streak}🔥</span>}
            </div>
            {me.streak > 0 && <p className="text-[10px] text-orange-300/80">day streak</p>}
          </div>
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex gap-2">
          <Primary className="flex-1 min-h-14 text-base font-extrabold inline-flex items-center justify-center gap-2" onClick={() => setChooseStart(true)}><Play size={18} fill="currentColor"/> Start workout</Primary>
          <label className="app-card px-3 min-w-[132px] flex flex-col justify-center gap-1">
            <span className="text-[10px] app-muted uppercase tracking-wider font-bold">Workout date</span>
            <input aria-label="Workout date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="bg-transparent text-sm font-semibold text-zinc-100 w-full outline-none"/>
          </label>
        </div>
        <p className="text-[11px] app-muted">By default, workouts are logged for today. Choose another date before starting to backdate a session.</p>
      </section>

      {last && <section className="space-y-3">
        <div><p className="app-kicker">Last workout</p><h2 className="text-lg font-extrabold mt-1">{last.title || 'Workout'}</h2></div>
        <Card>
          <div className="flex items-center justify-between gap-3"><p className="text-sm app-muted">{new Date(last.date + 'T00:00:00').toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'short',year:'numeric'})}</p><span className="text-xs text-[#86efac] font-semibold">{last.duration || 0} min</span></div>{last.startClock && last.endClock && <p className="text-xs text-zinc-500 mt-1">{last.startClock} – {last.endClock}</p>}
          <div className="grid grid-cols-3 gap-2 mt-4">
            <div><b className="text-xl">{last.exercises?.length || 0}</b><p className="text-[10px] app-muted">Exercises</p></div>
            <div><b className="text-xl">{(last.exercises || []).reduce((n,e)=>n+(e.sets || []).length,0)}</b><p className="text-[10px] app-muted">Sets</p></div>
            <div><b className="text-xl">{fmt(last.volume || 0)}</b><p className="text-[10px] app-muted">Volume</p></div>
          </div>
          <p className="text-xs app-muted mt-4 leading-5">{(last.exercises || []).map((e) => e.name).join(' · ')}</p>
        </Card>
      </section>}

      <section className="space-y-3">
        <div className="flex items-end justify-between"><div><p className="app-kicker">Training history</p><h2 className="text-lg font-extrabold mt-1">Last 4 sessions</h2></div><span className="text-xs app-muted">{mine.length} total</span></div>
        {mine.length ? <div className="space-y-2">{mine.slice(0,4).map(sessionRow)}</div> : <Card><p className="text-sm app-muted">No workouts logged yet. Your first session starts here.</p></Card>}
      </section>

      {chooseStart && <Modal title="Start your workout" onClose={() => setChooseStart(false)}>
        <div className="space-y-3">
          <p className="text-sm app-muted">Choose how you want to train on {new Date(startDate + 'T00:00:00').toLocaleDateString(undefined,{day:'numeric',month:'long',year:'numeric'})}.</p>
          <button onClick={startFreestyle} className="w-full rounded-xl border border-emerald-300/25 bg-emerald-300/[0.08] p-4 text-left hover:bg-emerald-300/[0.13]"><b className="block">Freestyle workout</b><span className="text-xs app-muted">Build your session exercise by exercise.</span></button>
          <div className="space-y-2"><p className="text-xs app-muted uppercase tracking-wider font-bold">Deploy a previous template</p>
            {templates.length ? templates.map((t) => <button key={t.id} onClick={() => startTemplate(t)} className="w-full rounded-xl border border-white/10 p-3 text-left flex items-center justify-between hover:bg-white/[0.04]"><span><b className="block text-sm">{t.name}</b><span className="text-xs app-muted">{t.split} · {t.exercises?.length || 0} exercises</span></span><Play size={16} className="text-emerald-300"/></button>) : <p className="text-sm app-muted">No templates yet. Choose freestyle to get started.</p>}
          </div>
        </div>
      </Modal>}
    </div>
  );
}
/* ---------- Templates tab ---------- */
function TemplatesTab({ uid, templates, customExercises = [], onDeploy }) {
  const [edit, setEdit] = useState(null);
  const addPack = async (k) => { for (const t of PACKS[k]) await addDoc(priv(uid), t); };
  const blank = { name: "New Template", split: "Push", color: "emerald", exercises: [ex("Bench Press")] };
  return (
    <div className="space-y-4">
      <Primary onClick={() => setEdit(blank)} className="w-full">New template</Primary>
      <Card><p className="text-sm font-semibold mb-2">Starter packs</p>
        <div className="flex flex-wrap gap-2">{Object.keys(PACKS).map((k) => <Ghost key={k} onClick={() => addPack(k)} className="!py-1.5">{k} ({PACKS[k].length})</Ghost>)}</div></Card>
      {templates.map((t) => (
        <Card key={t.id}><div className="flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color]}`} /><b>{t.name}</b><span className="text-xs text-zinc-400">{t.split}</span>
          <div className="ml-auto flex gap-1">
            <button className="p-2" onClick={() => setEdit(t)}><Pencil size={16} /></button>
            <button className="p-2" onClick={() => { const { id, ...r } = t; addDoc(priv(uid), { ...r, name: r.name + " (copy)" }); }}><Copy size={16} /></button>
            <button className="p-2 text-rose-400" onClick={() => deleteDoc(doc(priv(uid), t.id))}><Trash2 size={16} /></button></div></div>
          <p className="text-xs text-zinc-400 my-2">{t.exercises.map((e) => `${e.name} ${e.sets}×${e.reps}`).join(" · ")}</p>
          <Primary className="w-full" onClick={() => onDeploy(t)}>Deploy now</Primary></Card>
      ))}
      {edit && <TemplateEditor uid={uid} customExercises={customExercises} t={edit} onClose={() => setEdit(null)} onSave={async (t) => { const { id, ...r } = t; id ? await setDoc(doc(priv(uid), id), r) : await addDoc(priv(uid), r); setEdit(null); }} />}
    </div>
  );
}
function TemplateEditor({ uid, customExercises = [], t, onSave, onClose }) {
  const [d, setD] = useState(t);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingExerciseIndex, setEditingExerciseIndex] = useState(null);
  const setE = (i, p) => setD((old) => ({ ...old, exercises: old.exercises.map((e, j) => (j === i ? { ...e, ...p } : e)) }));
  const addExercise = (name, bw = BW_LIFTS.includes(name)) => {
    if (!name) return;
    setD((old) => ({ ...old, exercises: [...old.exercises, ex(name, 3, 8, bw ? 0 : 20)] }));
    setPickerOpen(false);
  };

  return (
    <Modal title="Template" onClose={onClose}>
      <div className="space-y-3">
        <Input className="w-full" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Template name" />
        <select className="w-full bg-zinc-800 rounded-lg p-2 text-sm" value={d.split} onChange={(e) => setD({ ...d, split: e.target.value })}>{SPLITS.map((s) => <option key={s}>{s}</option>)}</select>
        <div className="flex gap-2">{TAGS.map((c) => <button key={c} onClick={() => setD({ ...d, color: c })} className={`w-7 h-7 rounded-full ${TAGCLS[c]} ${d.color === c ? "ring-2 ring-white" : ""}`} />)}</div>
        {d.exercises.map((e, i) => (
          <div key={i} className="bg-zinc-900 rounded-xl p-3 space-y-2">
            <div className="flex gap-2 items-center"><div className="flex-1 min-w-0">{editingExerciseIndex === i ? <Input autoFocus className="w-full" value={e.name} aria-label={`Edit exercise ${i + 1} name`} onChange={(ev) => setE(i, { name: ev.target.value })} onKeyDown={(ev) => { if (ev.key === "Enter") setEditingExerciseIndex(null); }} /> : <b className="text-sm">{e.name}</b>}</div><button type="button" title="Edit exercise name" aria-label={`Edit ${e.name}`} className="p-2 rounded-lg hover:bg-white/10 text-zinc-300" onClick={() => setEditingExerciseIndex(editingExerciseIndex === i ? null : i)}><Pencil size={16}/></button><button type="button" title="Delete exercise" aria-label={`Delete ${e.name} from template`} className="p-2 rounded-lg hover:bg-rose-500/10 text-rose-400" onClick={() => { if (window.confirm(`Remove ${e.name} from this template?`)) { setD((old) => ({ ...old, exercises: old.exercises.filter((_, j) => j !== i) })); setEditingExerciseIndex(null); } }}><Trash2 size={16} /></button></div>
            <div className="grid grid-cols-3 gap-2 text-[11px] text-zinc-400">{[["Sets", "sets"], ["Reps", "reps"], ["Weight (kg)", "weight"]].map(([l, k]) => <label key={k}>{l}<Input type="number" inputMode="decimal" className="w-full mt-1" value={e[k]} onChange={(ev) => setE(i, { [k]: +ev.target.value })} /></label>)}</div>
          </div>
        ))}
        <button className="w-full rounded-xl border border-dashed border-emerald-300/30 bg-emerald-300/[0.04] p-3 flex items-center justify-center gap-2 text-sm font-semibold text-emerald-200" onClick={() => setPickerOpen(true)}><Plus size={16}/> Add exercise</button>
        <Primary className="w-full" onClick={() => onSave(d)}>Save template</Primary>
      </div>
      {pickerOpen && <ExercisePicker embedded uid={uid} customExercises={customExercises} onClose={() => setPickerOpen(false)} onAdd={(name, bw) => { addExercise(name, bw); setPickerOpen(false); }} />}
    </Modal>
  );
}

/* ---------- Calendar tab ---------- */
function CalendarTab({ uid, workouts, restDays = [], profiles, templates, goal, onDeploy, onProfile, onEdit, onDelete, onImport, onLogRestDay, onDeleteRestDay }) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [m, setM] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  const [scope, setScope] = useState("me"), [sel, setSel] = useState(today());
  const ym = iso(m).slice(0, 7);
  const inMonth = workouts.filter((w) => w.date.startsWith(ym));
  const mine = inMonth.filter((w) => w.uid === uid);
  const st = useMemo(() => computeStats(uid, profiles[uid], workouts, restDays), [uid, profiles, workouts, restDays]);
  const first = m.getDay(), n = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
  const goalN = 4 * goal;
  const myRestInMonth = restDays.filter((r) => r.uid === uid && r.date.startsWith(ym));
  const selectedRestDay = restDays.find((r) => r.uid === uid && r.date === sel);
  const selectedHasWorkout = workouts.some((w) => w.uid === uid && w.date === sel);
  const adjacentRestDay = restDays.some((r) => r.uid === uid && (r.date === addDays(sel, -1) || r.date === addDays(sel, 1)));
  const canLogRestDay = sel <= today() && !selectedHasWorkout && !selectedRestDay && !adjacentRestDay;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
        {[["This month", mine.length, "text-emerald-400"], ["Rest days", myRestInMonth.length, "text-sky-300"], ["Streak", st.streak, "text-amber-400"], ["PRs", mine.reduce((a, w) => a + (w.prs || 0), 0), "text-cyan-400"]].map(([l, v, c]) => <Card key={l}><div className={`text-2xl font-black ${c}`}>{v}</div><div className="text-xs text-zinc-400">{l}</div></Card>)}
      </div>
      <div><div className="flex justify-between text-xs text-zinc-400 mb-1"><span>Monthly goal</span><span>{mine.length}/{goalN}</span></div>
        <div className="h-2 bg-zinc-800 rounded-full overflow-hidden"><div className="h-full bg-emerald-400" style={{ width: `${Math.min(100, (mine.length / goalN) * 100)}%` }} /></div></div>
      <div className="flex items-center gap-2">
        <Ghost onClick={() => setM(new Date(m.getFullYear(), m.getMonth() - 1, 1))}>‹</Ghost>
        <b className="flex-1 text-center">{m.toLocaleString("default", { month: "long", year: "numeric" })}</b>
        <Ghost onClick={() => setM(new Date(m.getFullYear(), m.getMonth() + 1, 1))}>›</Ghost>
        <Ghost onClick={() => { const t = new Date(); setM(new Date(t.getFullYear(), t.getMonth(), 1)); setSel(today()); }}>Today</Ghost></div>
      <div className="flex gap-2">{[["me", "My workouts"], ["squad", "Squad view"]].map(([k, l]) => <button key={k} onClick={() => setScope(k)} className={`flex-1 py-2 rounded-lg text-sm ${scope === k ? "bg-[#101810] text-[#86efac] border border-[#28613a] font-bold" : "bg-zinc-800"}`}>{l}</button>)}</div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-zinc-500">{["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <div key={i}>{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} />;
          const ws = inMonth.filter((w) => w.date === d && (scope === "squad" || w.uid === uid));
          const isRestDay = scope === "me" && restDays.some((r) => r.uid === uid && r.date === d);
          return (
            <button key={d} onClick={() => setSel(d)} className={`aspect-square rounded-lg p-1 flex flex-col items-center justify-between text-xs ${sel === d ? "ring-2 ring-emerald-400" : ""} ${d === today() ? "bg-zinc-800" : "bg-zinc-900"} ${scope === "me" && ws.length ? "!bg-emerald-400/20" : ""} ${isRestDay ? "!bg-sky-400/15" : ""}`}>
              <span className="text-zinc-300">{+d.slice(8)}</span>
              {scope === "me" ? (ws[0] ? <span className="text-[9px] text-emerald-400 leading-none truncate max-w-full">{ws[0].split}{ws.some((w) => w.prs) && "★"}</span> : isRestDay ? <span className="text-[9px] text-sky-300 leading-none">REST</span> : null)
                : <div className="flex flex-wrap justify-center gap-px">{[...new Set(ws.map((w) => w.uid))].slice(0, 4).map((u) => <span key={u} className="text-[9px]">{profiles[u]?.emoji}</span>)}</div>}
            </button>
          );
        })}
      </div>
      <Card>
        <div className="flex flex-wrap items-center gap-2 mb-3"><b>{sel}</b><button className="ml-auto text-xs rounded-lg px-3 py-2 border border-emerald-400/30 text-emerald-200 bg-emerald-400/10 font-semibold" onClick={() => setImportOpen(true)}>Import FitNotes CSV</button><Primary className="!py-1.5" onClick={() => onDeploy(sel)}>Quick-deploy for this date</Primary></div>
        {scope === "me" && <div className="mb-3 flex flex-wrap items-center gap-2">
          {selectedRestDay ? <><span className="text-xs rounded-lg px-3 py-2 bg-sky-400/10 border border-sky-300/25 text-sky-200 font-semibold">✓ Rest day logged</span><button className="text-xs text-rose-300 px-2 py-2" onClick={() => onDeleteRestDay(selectedRestDay)}>Remove rest day</button></>
            : <button disabled={!canLogRestDay} title={adjacentRestDay ? "Only one rest day in a row is allowed" : selectedHasWorkout ? "A workout is already logged for this date" : sel > today() ? "Future rest days cannot be logged" : ""} onClick={() => onLogRestDay(sel)} className="text-xs rounded-lg px-3 py-2 border border-sky-300/25 bg-sky-400/10 text-sky-200 font-semibold disabled:opacity-35 disabled:cursor-not-allowed">Log rest day</button>}
          <span className="text-[10px] text-zinc-500">One consecutive rest day maximum. It keeps your streak alive.</span>
        </div>}
        {workouts.filter((w) => w.date === sel).map((w) => (
          <div key={w.id} className="border-t border-zinc-800 py-2 text-sm"><button className="flex items-center gap-2" onClick={() => onProfile(w.uid)}><Avatar p={profiles[w.uid]} size="w-6 h-6" text="text-xs" /><b>{profiles[w.uid]?.name}</b></button>
            <div className="flex items-center gap-2"><div className="text-zinc-300 flex-1">{w.title} · {w.importedFrom ? "duration unavailable" : `${w.duration}min`}{w.startClock && w.endClock ? ` · ${w.startClock}–${w.endClock}` : ''}{w.importedFrom ? " · FitNotes import" : ""} · {w.intensity}{w.prs > 0 && <span className="text-amber-400"> · {w.prs} PR ★</span>}</div>
              {w.uid === uid && <><button onClick={() => onEdit(w)} className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-emerald-400/15 text-emerald-300 font-semibold"><Pencil size={12} /> Edit</button>{deleteTarget === w.id ? <><button onClick={async () => { await onDelete(w); setDeleteTarget(null); }} className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-300 font-bold"><Trash2 size={12} /> Confirm</button><button onClick={() => setDeleteTarget(null)} className="text-xs text-zinc-400 px-1">Cancel</button></> : <button onClick={() => setDeleteTarget(w.id)} className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 font-semibold"><Trash2 size={12} /> Delete</button>}</>}</div>
            <div className="text-xs text-zinc-400">{w.exercises.map((e) => e.name).join(", ")}</div>{w.note && <div className="text-xs italic text-zinc-500">"{w.note}"</div>}</div>
        ))}
        {selectedRestDay && <div className="border-t border-sky-300/15 py-3 text-sm text-sky-200">☾ Rest day · counts toward your consistency streak</div>}
        {!workouts.some((w) => w.date === sel) && !selectedRestDay && <p className="text-sm text-zinc-500">No workouts logged this day.</p>}
        <div className="flex flex-wrap gap-2 mt-2">{templates.slice(0, 4).map((t) => <button key={t.id} onClick={() => onDeploy(sel)} className="text-xs px-2 py-1 rounded-full bg-zinc-800">{t.name}</button>)}</div>
      </Card>
      {importOpen && <FitNotesImportModal uid={uid} workouts={workouts} onClose={() => setImportOpen(false)} onImport={onImport} />}
    </div>
  );
}

function FitNotesImportModal({ uid, workouts, onClose, onImport }) {
  const [sessions, setSessions] = useState(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const existingDates = new Set(workouts.filter((w) => w.uid === uid).map((w) => w.date));
  const available = (sessions || []).filter((s) => !existingDates.has(s.date));
  const skipped = (sessions || []).filter((s) => existingDates.has(s.date));
  const readFile = async (file) => {
    if (!file) return;
    setError(""); setResult(null); setSessions(null); setFileName(file.name);
    try {
      const parsed = parseFitNotesSessions(await file.text(), "2026-12-01");
      if (!parsed.length) throw new Error("No sessions dated December 2026 or later were found in this CSV.");
      setSessions(parsed);
    } catch (e) { setError(e.message || "Could not read this CSV."); }
  };
  const importNow = async () => {
    if (!available.length) return;
    setBusy(true); setError("");
    try { const r = await onImport(available); setResult(r); }
    catch (e) { setError(e.message || "Import failed. Please try again."); }
    finally { setBusy(false); }
  };
  return <Modal title="Import FitNotes history" onClose={onClose}>
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/[.06] p-3 text-xs text-emerald-100">Importing into your currently signed-in Sieben profile. Only sessions from <b>December 2026 onward</b> are included.</div>
      <label className="block rounded-xl border border-dashed border-zinc-600 p-4 text-center cursor-pointer hover:border-emerald-400/60"><input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => readFile(e.target.files?.[0])}/><span className="text-sm font-bold text-emerald-200">Choose FitNotes CSV</span><span className="block text-xs text-zinc-500 mt-1">{fileName || "Select the export file from your device"}</span></label>
      {error && <p className="text-sm text-rose-300">{error}</p>}
      {sessions && <>
        <div className="grid grid-cols-3 gap-2 text-center"><div className="rounded-lg bg-zinc-800 p-2"><b className="block text-xl">{sessions.length}</b><span className="text-[10px] text-zinc-400">Sessions found</span></div><div className="rounded-lg bg-zinc-800 p-2"><b className="block text-xl text-emerald-300">{available.length}</b><span className="text-[10px] text-zinc-400">Ready to import</span></div><div className="rounded-lg bg-zinc-800 p-2"><b className="block text-xl text-amber-300">{skipped.length}</b><span className="text-[10px] text-zinc-400">Already logged</span></div></div>
        <div className="max-h-64 overflow-y-auto space-y-2">{sessions.map((s) => <div key={s.date} className="rounded-xl bg-zinc-900 border border-white/5 p-3"><div className="flex items-center justify-between gap-2"><b className="text-sm">{s.date}</b><span className={`text-[10px] font-bold ${existingDates.has(s.date) ? "text-amber-300" : "text-emerald-300"}`}>{existingDates.has(s.date) ? "SKIP · DATE EXISTS" : "READY"}</span></div><p className="text-xs text-zinc-300 mt-1">{s.title}</p><p className="text-[11px] text-zinc-500 mt-1">{s.exercises.length} exercises · {s.exercises.reduce((n, e) => n + e.sets.length, 0)} sets</p></div>)}</div>
        <p className="text-[11px] text-zinc-500">Weights are stored in kg. Imported sessions are marked complete; the CSV does not provide start/end times or workout duration, so those remain blank. Existing workouts on the same date will not be overwritten.</p>
      </>}
      {result && <div className="rounded-xl bg-emerald-400/10 border border-emerald-400/25 p-3 text-sm text-emerald-200">Imported {result.imported} session(s). {result.skipped} date(s) were skipped because a workout already existed.</div>}
      <div className="flex gap-2"><button className="flex-1 rounded-xl bg-zinc-800 py-2.5 text-sm" onClick={onClose}>Close</button><Primary className="flex-1" disabled={!available.length || busy} onClick={importNow}>{busy ? "Importing…" : `Import ${available.length} session${available.length === 1 ? "" : "s"}`}</Primary></div>
    </div>
  </Modal>;
}

/* ---------- Leaderboard ---------- */
function LeaderboardTab({ uid, rows, end, crown, onProfile }) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(false), [draft, setDraft] = useState("");
  const iAmKing = crown.uid === uid;
  const king = rows.find((r) => r.uid === crown.uid);
  const saveTitle = async () => {
    await setDoc(doc(pub("settings"), "champion"), { uid, title: draft.trim().slice(0, 40) });
    setEditTitle(false);
  };
  const sorted = [...rows].sort((a, b) => b.consistency - a.consistency);
  const days = Math.ceil((new Date(end + "T23:59:59") - new Date()) / 86400000);
  return (
    <div className="space-y-4">
      <Card className="text-center bg-gradient-to-br from-zinc-900 to-emerald-950/40">
        <div className="text-xs text-zinc-400">Semester finale</div>
        <div className="text-5xl font-black text-emerald-400">{Math.max(0, days)}</div><div className="text-sm text-zinc-300">days left · ends {end}</div>
        <button className="text-xs underline text-zinc-400 mt-1" onClick={() => setEditing(!editing)}>Edit end date</button>
        {editing && <Input type="date" className="mt-2" value={end} onChange={(e) => setDoc(doc(pub("settings"), "challenge"), { semesterEnd: e.target.value })} />}
      </Card>
      {king && (
        <Card className="text-center !border-amber-400/60">
          <div className="text-xs text-amber-400">👑 Reigning consistency champion</div>
          <div className="font-black text-xl">{king.profile?.name}</div>
          {crown.title && <div className="text-amber-300 italic">"{crown.title}"</div>}
          {iAmKing && !editTitle && <button className="text-xs underline text-zinc-400 mt-1" onClick={() => { setDraft(crown.title); setEditTitle(true); }}>{crown.title ? "Change your title" : "Set your title"}</button>}
          {iAmKing && editTitle && <div className="flex gap-2 mt-2"><Input className="flex-1" maxLength={40} placeholder="e.g. Iron Warden of Room 12" value={draft} onChange={(e) => setDraft(e.target.value)} /><Primary onClick={saveTitle}>Save</Primary></div>}
          {iAmKing && <p className="text-[11px] text-zinc-500 mt-1">The crown goes to whoever has the highest consistency points.</p>}
        </Card>
      )}
      <div className="flex items-center justify-between gap-3"><div><p className="app-kicker">Consistency leaderboard</p><h2 className="text-xl font-black">Show up. Stay consistent.</h2></div><div className="text-right"><p className="text-[10px] text-zinc-500">Your growth points</p><p className="text-lg font-black text-cyan-300">{fmt(rows.find((r) => r.uid === uid)?.growthScore || 0)}</p><p className="text-[9px] text-zinc-600">display only · not ranked</p></div></div>
      <div className="grid grid-cols-3 gap-2 items-end">
        {[1, 0, 2].map((i) => sorted[i] && (
          <button key={i} onClick={() => onProfile(sorted[i].uid)} className={`bg-zinc-900 rounded-2xl p-3 text-center border ${i === 0 ? "border-amber-400 pb-8" : "border-zinc-800"}`}>
            <div className="text-xl">{["🥇", "🥈", "🥉"][i]}</div><Avatar p={sorted[i].profile} size="w-12 h-12 mx-auto" text="text-2xl" />
            <div className="text-sm font-semibold truncate">{sorted[i].profile?.name}</div><div className="text-xs text-emerald-400">{fmt(sorted[i].consistency)} pts</div></button>
        ))}
      </div>
      <Card className="overflow-x-auto !p-2 sm:!p-4"><div className="text-xs text-zinc-500 mb-2">Growth points are shown for reference only and never affect rank.</div><table className="w-full text-sm"><thead><tr className="text-zinc-400 text-xs text-left"><th>#</th><th>Name</th><th>Wkts</th><th className="hidden sm:table-cell">Streak</th><th>Growth pts</th><th className="hidden sm:table-cell">PRs</th><th>Consistency pts</th></tr></thead>
        <tbody>{sorted.map((r, i) => (
          <tr key={r.uid} className="border-t border-zinc-800 cursor-pointer" onClick={() => onProfile(r.uid)}>
            <td className="py-2">{i + 1}</td><td className="pr-2 max-w-[9rem]"><div className="truncate">{r.profile?.name}</div><div className="sm:hidden text-[10px] text-zinc-500">🔥{r.streak} · {r.prs} PRs</div>{r.uid === crown.uid && <span className="text-amber-400 text-xs">👑 {crown.title}</span>} {r.uid === uid && <span className="text-[10px] bg-emerald-400 text-zinc-950 rounded px-1">YOU</span>}</td>
            <td>{r.total}</td><td className="hidden sm:table-cell">{r.streak}</td><td className="text-cyan-300">{fmt(r.growthScore)}</td><td className="hidden sm:table-cell">{r.prs}</td><td className="font-bold text-emerald-400">{fmt(r.consistency)}</td></tr>))}</tbody></table></Card>
    </div>
  );
}
function ProfileDrawer({ row, workouts, onClose }) {
  const tops = Object.entries(row.series).map(([n, p]) => [n, Math.max(...p.map((x) => x.v))]).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return (
    <Modal title={row.profile?.name || "Roommate"} onClose={onClose}>
      <div className="flex items-center gap-3 mb-4"><Avatar p={row.profile} size="w-14 h-14" text="text-3xl" />
        <div className="text-sm text-zinc-300">{row.total} sessions · <Flame size={12} className="inline text-amber-400" /> {row.streak} · {fmt(row.growth, 1)}% growth · {row.prs} PRs</div></div>
      <p className="text-xs text-zinc-400 mb-1">Last 12 weeks</p><Heatmap dates={row.dates} />
      <p className="text-xs text-zinc-400 mt-4 mb-1">Top estimated 1RMs</p>
      {tops.map(([n, v]) => <div key={n} className="flex justify-between text-sm"><span>{n}</span><b className="text-cyan-400">{fmt(v)} kg</b></div>)}
      <p className="text-xs text-zinc-400 mt-4 mb-1">Recent sessions</p>
      {workouts.filter((w) => w.uid === row.uid).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4).map((w) => <div key={w.id} className="text-sm text-zinc-300">{w.date} · {w.title}</div>)}
    </Modal>
  );
}

/* ---------- Feed ---------- */
function FeedTab({ uid, workouts, profiles, crown, onProfile }) {
  const react = (w, e) => updateDoc(doc(pub("workouts"), w.id), { [`reactions.${e}`]: (w.reactions?.[e] || []).includes(uid) ? arrayRemove(uid) : arrayUnion(uid) });
  const list = [...workouts].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  if (!list.length) return <Card><p className="text-sm text-zinc-400">Nothing logged yet. Be the first to post a session.</p></Card>;
  return (
    <div className="space-y-3">{list.map((w) => (
      <Card key={w.id}>
        <button className="flex items-center gap-2 mb-2" onClick={() => onProfile(w.uid)}><Avatar p={profiles[w.uid]} /><div className="text-left"><b className="text-sm">{profiles[w.uid]?.name}</b>{w.uid === crown.uid && <span className="text-amber-400 text-xs ml-1">👑 {crown.title}</span>}<div className="text-xs text-zinc-400">{w.date} · {w.duration}min · {w.intensity}</div></div></button>
        <div className="font-semibold">{w.title} <span className="text-xs text-zinc-400">{w.split}</span>{w.prs > 0 && <span className="ml-2 text-xs bg-amber-400 text-zinc-950 rounded-full px-2 py-0.5">{w.prs} PR</span>}</div>
        {w.note && <p className="text-sm italic text-zinc-400">"{w.note}"</p>}
        <div className="grid grid-cols-2 gap-1 my-2 text-xs">{w.exercises.map((e, i) => <div key={i} className="bg-zinc-800 rounded-lg px-2 py-1 truncate">{e.sets.some((s) => s.pr) && <Star size={12} className="inline text-amber-400 mr-1" />}{e.name} · {e.sets.length} sets</div>)}</div>
        <div className="flex gap-2">{["🔥", "💪", "🏆"].map((e) => { const l = w.reactions?.[e] || []; return <button key={e} onClick={() => react(w, e)} className={`px-3 py-1 rounded-full text-sm ${l.includes(uid) ? "bg-emerald-400/20 ring-1 ring-emerald-400" : "bg-zinc-800"}`}>{e} {l.length}</button>; })}</div>
      </Card>))}</div>
  );
}

/* ---------- Stats ---------- */
function StatsTab({ me, rows }) {
  const lifts = Object.keys(me.series);
  const [lift, setLift] = useState("");
  const cur = lift || lifts[0];
  const base = me.profile?.baselines?.[cur];
  const data = (me.series[cur] || []).map((p) => ({ date: p.date.slice(5), v: +fmt(p.v, 1) }));
  if (base) data.unshift({ date: "start", v: +base });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">{[["Sessions", me.total, "text-emerald-400"], ["Streak", me.streak, "text-amber-400"], ["Avg growth", fmt(me.growth, 1) + "%", "text-cyan-400"], ["PRs", me.prs, "text-amber-400"]].map(([l, v, c]) => <Card key={l}><div className={`text-3xl font-black ${c}`}>{v}</div><div className="text-xs text-zinc-400">{l}</div></Card>)}</div>
      <Card><p className="text-sm font-semibold mb-2">12-week consistency</p><div className="overflow-x-auto"><Heatmap dates={me.dates} /></div></Card>
      <Card><div className="flex items-center mb-2"><p className="text-sm font-semibold flex-1">Estimated 1RM</p>
        <select className="bg-zinc-800 rounded-lg text-sm p-1" value={cur || ""} onChange={(e) => setLift(e.target.value)}>{lifts.map((l) => <option key={l}>{l}</option>)}</select></div>
        {data.length ? <div className="h-52"><ResponsiveContainer><LineChart data={data}><XAxis dataKey="date" stroke="#71717a" fontSize={11} /><YAxis stroke="#71717a" fontSize={11} domain={["auto", "auto"]} /><Tooltip contentStyle={{ background: "#18181b", border: "1px solid #3f3f46" }} /><Line dataKey="v" stroke="#22d3ee" strokeWidth={2} dot /></LineChart></ResponsiveContainer></div>
          : <p className="text-sm text-zinc-500">Complete some sets to see your strength curve.</p>}</Card>
      <Card><p className="text-sm font-semibold mb-2">Sessions by roommate</p>
        <div className="h-48"><ResponsiveContainer><BarChart data={rows.map((r) => ({ name: r.profile?.name || "?", s: r.total }))}><XAxis dataKey="name" stroke="#71717a" fontSize={11} /><YAxis allowDecimals={false} stroke="#71717a" fontSize={11} /><Tooltip contentStyle={{ background: "#18181b", border: "1px solid #3f3f46" }} /><Bar dataKey="s" fill="#34d399" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div></Card>
    </div>
  );
}

/* ---------- App shell ---------- */
const TABS = [["profile", "Profile", UserCircle], ["calendar", "Calendar", CalendarDays], ["board", "Leaderboard", Trophy], ["templates", "Templates", LayoutList]];

export default function SemesterGymPortal() {
  const [user, setUser] = useState(undefined);
  const [profiles, setProfiles] = useState(null);
  const [workouts, setWorkouts] = useState([]);
  const [restDays, setRestDays] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [customExercises, setCustomExercises] = useState([]);
  const [end, setEnd] = useState(defaultEnd());
  const [tab, setTab] = useState("profile");
  const [workoutTabMounted, setWorkoutTabMounted] = useState(false);
  const [workoutPaused, setWorkoutPaused] = useState(false);
  const [recoveryDraft, setRecoveryDraft] = useState(null);
  const [deployDate, setDeployDate] = useState(null);
  const [deployTemplate, setDeployTemplate] = useState(null);
  const [freestyleStart, setFreestyleStart] = useState(false);
  const [editWorkout, setEditWorkout] = useState(null);
  const [account, setAccount] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [champ, setChamp] = useState(undefined);

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    localGet("drafts", user.uid).then((draft) => {
      if (cancelled || !draft?.session) return;
      const now = Date.now();
      const awaySeconds = Math.max(0, Math.floor((now - (draft.savedAt || now)) / 1000));
      const recoveredSession = { ...draft.session, pausedAt: now, pausedSeconds: (draft.session.pausedSeconds || 0) + awaySeconds, endedAt: null };
      setRecoveryDraft({ session: recoveredSession, savedAt: now });
      setWorkoutTabMounted(true);
      setWorkoutPaused(true);
      setTab("activeWorkout");
    }).catch((err) => console.error("Could not recover local workout", err));
    return () => { cancelled = true; };
  }, [user?.uid]);
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const syncPending = async () => {
      const pending = (await localGetAll("outbox")).filter((item) => item.uid === user.uid);
      for (const item of pending) {
        if (cancelled) break;
        try { await syncWorkoutOutboxItem(item); }
        catch (err) { console.warn("Workout remains in local sync queue", item.key, err); }
      }
    };
    syncPending();
    window.addEventListener("online", syncPending);
    return () => { cancelled = true; window.removeEventListener("online", syncPending); };
  }, [user?.uid]);
  useEffect(() => {
    if (!user) return;
    const u1 = onSnapshot(pub("profiles"), (s) => setProfiles(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))));
    const u2 = onSnapshot(pub("workouts"), (s) => {
      const docs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      // Automatically clean up duplicate entries already in Firestore. Keep
      // the earliest saved entry for each (user, date), deleting the extras.
      const groups = new Map();
      docs.forEach((w) => {
        if (!w.uid || !w.date) return;
        const key = `${w.uid}__${w.date}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(w);
      });
      const duplicateIds = [];
      groups.forEach((items) => {
        if (items.length < 2) return;
        items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id));
        duplicateIds.push(...items.slice(1).map((w) => w.id));
      });
      if (duplicateIds.length) {
        Promise.all(duplicateIds.map((id) => deleteDoc(doc(pub("workouts"), id)).catch((e) => console.error("Could not remove duplicate workout", id, e))));
      }
      setWorkouts(docs.filter((w) => !duplicateIds.includes(w.id)));
    });
    const u3 = onSnapshot(priv(user.uid), (s) => {
      const items = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      setTemplates(items.filter((x) => x.kind !== "customExercise"));
      setCustomExercises(items.filter((x) => x.kind === "customExercise"));
    });
    const u4 = onSnapshot(doc(pub("settings"), "challenge"), (s) => s.exists() && setEnd(s.data().semesterEnd));
    const u5 = onSnapshot(doc(pub("settings"), "champion"), (s) => setChamp(s.exists() ? s.data() : null));
    const u6 = onSnapshot(pub("restDays"), (s) => setRestDays(s.docs.map((d) => ({ id: d.id, ...d.data() }))));
    return () => [u1, u2, u3, u4, u5, u6].forEach((f) => f());
  }, [user?.uid]);

  const rows = useMemo(() => (profiles ? Object.keys(profiles).map((id) => computeStats(id, profiles[id], workouts, restDays)) : []), [profiles, workouts, restDays]);

  const topRow = useMemo(() => [...rows].sort((a, b) => b.consistency - a.consistency)[0], [rows]);
  const topUid = topRow && topRow.consistency > 0 ? topRow.uid : null;
  const crown = { uid: topUid, title: topUid && champ?.uid === topUid ? champ.title : "" };
  useEffect(() => {
    // a new #1 takes the throne: start with a blank title
    if (user && topUid === user.uid && champ !== undefined && champ?.uid !== user.uid)
      setDoc(doc(pub("settings"), "champion"), { uid: user.uid, title: "" });
  }, [topUid, champ, user?.uid]);

  if (user === undefined || (user && profiles === null)) return <div className="min-h-screen bg-zinc-950 text-zinc-400 flex items-center justify-center">Loading…</div>;
  if (!user) return <AuthScreen />;
  const profile = profiles[user.uid];
  if (!profile) return <div className="min-h-screen bg-zinc-950 text-zinc-100 p-6 max-w-md mx-auto"><h2 className="text-2xl font-black mb-4">Set up your competitor profile</h2><Onboarding uid={user.uid} /></div>;
  const me = rows.find((r) => r.uid === user.uid);
  const deploy = (templateOrDate, maybeDate) => {
    if (templateOrDate === "templates") { setTab("templates"); return; }
    const isTemplate = templateOrDate && typeof templateOrDate === "object";
    setEditWorkout(null);
    setWorkoutTabMounted(true);
    if (!workoutTabMounted) setWorkoutPaused(false);
    setDeployTemplate(isTemplate ? templateOrDate : null);
    setFreestyleStart(!isTemplate);
    setDeployDate(isTemplate ? (maybeDate || today()) : (maybeDate || templateOrDate || today()));
    setTab("activeWorkout");
  };
  const navigateTo = (nextTab) => setTab(nextTab);

  return (
    <div className="app-shell pb-28 overflow-x-hidden">
      <style>{APP_STYLES}</style>
      <header className="app-header sticky top-0 z-40 h-16 backdrop-blur border-b flex items-center px-4 sm:px-6 gap-4">
        <img src="/logo.png" alt="" className="h-8 w-auto" /><b className="app-brand font-black text-lg">Sieben<span className="text-emerald-300">.</span></b>
        {tab === "activeWorkout" && <button onClick={() => navigateTo("profile")} className="text-xs text-emerald-200 font-semibold">← Profile</button>}
        {tab !== "activeWorkout" && workoutPaused && <button onClick={() => setTab("activeWorkout")} className="text-[11px] font-bold text-amber-200 bg-amber-300/10 border border-amber-300/25 rounded-lg px-2 py-1">Ⅱ Workout paused · Resume</button>}
        <nav className="hidden md:flex gap-1 ml-6">{TABS.map(([k, l]) => <button key={k} onClick={() => navigateTo(k)} className={`px-3 py-2 rounded-xl text-sm font-semibold transition ${tab === k ? "app-tab-active" : "text-zinc-400 hover:text-zinc-100"}`}>{l}</button>)}</nav>
        <button className="ml-auto flex items-center gap-2" onClick={() => setAccount(true)}><span className="text-sm text-zinc-300 hidden sm:block">{profile.name}</span><Avatar p={profile} size="w-8 h-8" text="text-base" /></button>
      </header>
      <main className="app-main mx-auto">
        {tab === "profile" && <ProfileTab me={me} profile={profile} workouts={workouts} rows={rows} crown={crown} templates={templates} onDeploy={deploy} onProfile={(id) => setDrawer(id)} />}
        {workoutTabMounted && <div style={{ display: tab === "activeWorkout" ? "block" : "none" }}><WorkoutTab uid={user.uid} templates={templates} customExercises={customExercises} workouts={workouts} leaderboardRows={rows} profile={profile} initialDate={deployDate} initialTemplate={deployTemplate} initialFreestyle={freestyleStart} initialWorkout={editWorkout} recoveryDraft={recoveryDraft} onDraftRecovered={() => setRecoveryDraft(null)} isActive={tab === "activeWorkout"} onPauseChange={setWorkoutPaused} onTemplateStarted={() => { setDeployTemplate(null); setFreestyleStart(false); }} onEditComplete={() => { setEditWorkout(null); setWorkoutPaused(false); }} /></div>}
        {tab === "templates" && <TemplatesTab uid={user.uid} templates={templates} customExercises={customExercises} onDeploy={deploy} />}
        {tab === "calendar" && <CalendarTab uid={user.uid} workouts={workouts} restDays={restDays} profiles={profiles} templates={templates} goal={profile.weeklyGoal} onDeploy={deploy} onProfile={(id) => setDrawer(id)} onLogRestDay={async (date) => {
          try {
            if (workouts.some((w) => w.uid === user.uid && w.date === date)) throw new Error("A workout is already logged for this date.");
            if (restDays.some((r) => r.uid === user.uid && (r.date === addDays(date, -1) || r.date === addDays(date, 1)))) throw new Error("Only one rest day in a row is allowed.");
            if (date > today()) throw new Error("Future rest days cannot be logged.");
            const ref = doc(pub("restDays"), `${user.uid}_${date}`);
            const prevRef = doc(pub("restDays"), `${user.uid}_${addDays(date, -1)}`);
            const nextRef = doc(pub("restDays"), `${user.uid}_${addDays(date, 1)}`);
            await runTransaction(db, async (tx) => {
              const [existing, previous, next] = await Promise.all([tx.get(ref), tx.get(prevRef), tx.get(nextRef)]);
              if (existing.exists()) throw new Error("A rest day is already logged for this date.");
              if (previous.exists() || next.exists()) throw new Error("Only one rest day in a row is allowed.");
              tx.set(ref, { uid: user.uid, date, createdAt: Date.now(), kind: "restDay" });
            });
          } catch (err) { console.error("Rest day log failed", err); window.alert(err.message || "Could not log this rest day."); }
        }} onDeleteRestDay={async (r) => { try { await deleteDoc(doc(pub("restDays"), r.id)); } catch (err) { console.error("Rest day delete failed", err); window.alert("Could not remove this rest day."); } }} onDelete={async (w) => { try { await deleteDoc(doc(pub("workouts"), w.id)); } catch (err) { console.error("Workout delete failed", err); window.alert("Could not delete this workout. Please try again."); } }} onImport={async (sessions) => {
          const current = await getDocs(query(pub("workouts"), where("uid", "==", user.uid)));
          const dates = new Set(current.docs.map((d) => d.data().date));
          let imported = 0, skipped = 0;
          for (const session of sessions) {
            if (dates.has(session.date)) { skipped++; continue; }
            const workoutRef = doc(pub("workouts"), `${user.uid}_${session.date}`);
            const payload = { ...session, uid: user.uid, createdAt: Date.now(), reactions: {}, importedFrom: "FitNotes", importedAt: Date.now() };
            const didImport = await runTransaction(db, async (tx) => {
              const existing = await tx.get(workoutRef);
              if (existing.exists()) return false;
              tx.set(workoutRef, payload);
              return true;
            });
            if (didImport) { imported++; dates.add(session.date); } else skipped++;
          }
          return { imported, skipped };
        }} onEdit={(w) => { setWorkoutTabMounted(true); setWorkoutPaused(false); setEditWorkout(w); setDeployTemplate(null); setFreestyleStart(false); setDeployDate(w.date); setTab("activeWorkout"); }} />}
        {tab === "board" && <LeaderboardTab uid={user.uid} rows={rows} end={end} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "feed" && <FeedTab uid={user.uid} workouts={workouts} profiles={profiles} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "stats" && <StatsTab me={me} rows={rows} />}
      </main>
      <nav className="app-nav app-mobile-nav md:hidden fixed bottom-0 inset-x-0 z-40 border-t grid grid-cols-4 pb-[env(safe-area-inset-bottom)]">
        {TABS.map(([k, l, I]) => <button key={k} onClick={() => navigateTo(k)} className={`py-3 flex flex-col items-center gap-1 text-[10px] font-semibold ${tab === k ? "app-tab-active" : "text-zinc-500"}`}><I size={20} />{l}</button>)}
      </nav>
      {account && <AccountModal user={user} profile={profile} onClose={() => setAccount(false)} />}
      {drawer && rows.find((r) => r.uid === drawer) && <ProfileDrawer row={rows.find((r) => r.uid === drawer)} workouts={workouts} onClose={() => setDrawer(null)} />}
    </div>
  );
}