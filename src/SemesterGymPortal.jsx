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
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar } from "recharts";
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

/* ---------- Constants & helpers ---------- */
const EMOJIS = ["💪", "🔥", "🦍", "🐺", "🦁", "🏋️", "⚡", "🥇", "🐉", "🚀"];
const GRADS = ["from-emerald-400 to-cyan-500", "from-amber-400 to-rose-500", "from-fuchsia-500 to-indigo-500",
  "from-sky-400 to-blue-600", "from-lime-400 to-emerald-600", "from-orange-400 to-red-600"];
const SPLITS = ["Push", "Pull", "Legs", "Upper", "Lower", "Full Body", "Calisthenics", "Cardio"];
const TAGS = ["emerald", "cyan", "amber", "rose", "violet", "sky"];
const TAGCLS = { emerald: "bg-emerald-400", cyan: "bg-cyan-400", amber: "bg-amber-400", rose: "bg-rose-400", violet: "bg-violet-400", sky: "bg-sky-400" };
const LIFTS = ["Bench Press", "Squat", "Deadlift", "Overhead Press", "Barbell Row", "Pull-up", "Push-up", "Dip", "Incline DB Press",
  "Lat Pulldown", "Leg Press", "Romanian Deadlift", "Lunge", "Bicep Curl", "Tricep Pushdown", "Lateral Raise", "Cable Fly",
  "Face Pull", "Leg Curl", "Calf Raise"];
const BW_LIFTS = ["Pull-up", "Push-up", "Dip"];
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
function computeStats(uid, profile, all) {
  const mine = all.filter((w) => w.uid === uid);
  const dates = new Set(mine.map((w) => w.date));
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
  return { uid, profile, total, streak, growth, prs, consistency, growthScore, score: consistency + growthScore, series, dates };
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
const Card = ({ children, className = "" }) => <div className={`bg-zinc-900 border border-zinc-800 rounded-2xl p-4 ${className}`}>{children}</div>;
const Btn = ({ children, className = "", ...p }) => (
  <button {...p} className={`px-4 py-2.5 rounded-xl font-semibold text-sm active:scale-95 transition disabled:opacity-40 ${className}`}>{children}</button>
);
const Primary = (p) => <Btn {...p} className={`bg-emerald-400 text-zinc-950 hover:bg-emerald-300 ${p.className || ""}`} />;
const Ghost = (p) => <Btn {...p} className={`bg-zinc-800 text-zinc-200 hover:bg-zinc-700 ${p.className || ""}`} />;
const Input = (p) => <input {...p} className={`bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base sm:text-sm text-zinc-100 outline-none focus:border-emerald-400 ${p.className || ""}`} />;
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
function WorkoutTab({ uid, templates, workouts, initialDate, initialTemplate, onTemplateStarted, profile }) {
  const [date, setDate] = useState(initialDate || today());
  const [session, setSession] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [rest, setRest] = useState({ preset: 90, left: 0 });
  const [wrap, setWrap] = useState(false);
  useEffect(() => { if (initialDate) setDate(initialDate); }, [initialDate]);
  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => { setElapsed((e) => e + 1); setRest((r) => (r.left > 0 ? { ...r, left: r.left - 1 } : r)); }, 1000);
    return () => clearInterval(t);
  }, [!!session]);

  const history = useMemo(() => workouts.filter((w) => w.uid === uid), [workouts, uid]);
  const histBest = (name) => Math.max(0, ...history.flatMap((w) => (w.exercises || []).filter((e) => e.name === name).flatMap((e) => (e.sets || []).filter((set) => set.done).map((set) => +set.w || 0))));

  const start = (t) => {
    setElapsed(0);
    setSession({
      tplId: t?.id || null, title: t?.name || "Freestyle Session", split: t?.split || "Freestyle", date,
      exercises: (t?.exercises || []).map((e) => ({ name: e.name, bw: !!e.bw, skipped: false,
        sets: Array.from({ length: e.sets }, () => ({ w: e.weight, r: e.reps, done: false, pr: false })) })),
    });
  };
  useEffect(() => {
    if (initialTemplate) { start(initialTemplate); onTemplateStarted?.(); }
  }, [initialTemplate]);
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
  const setEx = (ei, patch) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => (i === ei ? { ...e, ...patch } : e)) }));
  const addSet = (ei) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => { if (i !== ei) return e; const l = e.sets[e.sets.length - 1] || { w: 20, r: 8 }; return { ...e, sets: [...e.sets, { w: l.w, r: l.r, done: false, pr: false }] }; }) }));
  const delSet = (ei) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => (i === ei ? { ...e, sets: e.sets.slice(0, -1) } : e)) }));
  const addEx = (name) => name && setSession((s) => ({ ...s, exercises: [...s.exercises, { name, bw: BW_LIFTS.includes(name), skipped: false, sets: [{ w: 20, r: 8, done: false, pr: false }] }] }));

  const totalSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.length, 0) || 0;
  const doneSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.filter((s) => s.done).length, 0) || 0;

  const finish = async ({ intensity, note, duration, saveTpl }) => {
    const exercises = session.exercises.filter((e) => !e.skipped && e.sets.some((s) => s.done))
      .map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) }));
    const prs = exercises.filter((e) => e.sets.some((s) => s.pr)).length;
    const volume = exercises.reduce((a, e) => a + e.sets.reduce((b, s) => b + (+s.w || 0) * (+s.r || 0), 0), 0);
    // A user may have only one workout document per calendar day. First catch
    // legacy/random-ID entries, then use a deterministic ID + transaction so
    // two tabs/devices cannot create the same user's daily entry concurrently.
    const dailyQuery = query(pub("workouts"), where("uid", "==", uid));
    const existingDaily = await getDocs(dailyQuery);
    if (existingDaily.docs.some((d) => d.data().date === session.date)) {
      window.alert(`You already have a workout logged for ${session.date}. Only one entry per day is allowed.`);
      return;
    }
    const workoutRef = doc(pub("workouts"), `${uid}_${session.date}`);
    try {
      await runTransaction(db, async (tx) => {
        const existing = await tx.get(workoutRef);
        if (existing.exists()) throw new Error("DAILY_WORKOUT_EXISTS");
        tx.set(workoutRef, { uid, date: session.date, title: session.title, split: session.split, intensity, note, duration, exercises, prs, volume, reactions: {}, createdAt: Date.now() });
      });
    } catch (err) {
      if (err.message === "DAILY_WORKOUT_EXISTS") {
        window.alert(`You already have a workout logged for ${session.date}. Only one entry per day is allowed.`);
        return;
      }
      throw err;
    }
    if (saveTpl && session.tplId) {
      const t = templates.find((x) => x.id === session.tplId);
      if (t) await updateDoc(doc(priv(uid), t.id), { exercises: session.exercises.filter((e) => !e.skipped).map((e) => ({ name: e.name, bw: e.bw, sets: e.sets.length, reps: +e.sets[0]?.r || 8, weight: +e.sets[0]?.w || 0 })) });
    }
    setSession(null); setWrap(false);
  };

  if (!session) return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-3"><label className="text-sm text-zinc-400">Workout date</label><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Card>
      <Ghost className="w-full" onClick={() => start(null)}>Start freestyle session</Ghost>
      {templates.length === 0 && <Card><p className="text-sm text-zinc-400">No templates yet. Add a starter pack in the Templates tab to get one-tap workouts.</p></Card>}
      <div className="grid sm:grid-cols-2 gap-3">
        {templates.map((t) => (
          <Card key={t.id}><div className="flex items-center gap-2 mb-1"><span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color]}`} /><b>{t.name}</b><span className="text-xs text-zinc-400 ml-auto">{t.split}</span></div>
            <p className="text-xs text-zinc-400 mb-3">{t.exercises.length} exercises</p>
            <Primary className="w-full flex items-center justify-center gap-2" onClick={() => start(t)}><Play size={16} />Start workout</Primary></Card>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="sticky top-14 z-30 bg-zinc-950/95 backdrop-blur pb-3 pt-1 space-y-2">
        <div className="flex items-center gap-3">
          <Input className="flex-1 font-bold" value={session.title} onChange={(e) => setSession({ ...session, title: e.target.value })} />
          <span className="font-mono text-emerald-400">{mmss(elapsed)}</span>
        </div>
        <div className="flex items-center gap-3 text-xs text-zinc-400">
          <span>{doneSets}/{totalSets} sets</span>
          <div className="flex-1 h-2 bg-zinc-800 rounded-full overflow-hidden"><div className="h-full bg-gradient-to-r from-emerald-400 to-cyan-400" style={{ width: `${totalSets ? (doneSets / totalSets) * 100 : 0}%` }} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs"><Timer size={14} className="text-amber-400" />
          {[60, 90, 120].map((p) => <button key={p} onClick={() => setRest({ preset: p, left: 0 })} className={`px-2 py-1 rounded-md ${rest.preset === p ? "bg-amber-400 text-zinc-950" : "bg-zinc-800"}`}>{p}s</button>)}
          <span className="font-mono text-amber-400 ml-auto">{rest.left > 0 ? `Rest ${mmss(rest.left)}` : "Ready"}</span>
          <button className="text-zinc-400 underline" onClick={() => setRest({ ...rest, left: 0 })}>reset</button></div>
      </div>
      {session.exercises.map((e, ei) => (
        <Card key={ei} className={e.skipped ? "opacity-50" : ""}>
          <div className="flex flex-wrap items-center gap-2 mb-1"><b className="flex-1 min-w-[8rem]">{e.name}</b>
            <button onClick={() => setEx(ei, { bw: !e.bw })} className="text-xs px-2 py-1 rounded-md bg-zinc-800">{e.bw ? "Bodyweight ✓" : "BW?"}</button>
            <button onClick={() => setEx(ei, { skipped: !e.skipped })} className="text-xs px-2 py-1 rounded-md bg-zinc-800">{e.skipped ? "Unskip" : "Skip"}</button></div>
          <p className="text-xs text-amber-400 mb-3">PR: {histBest(e.name) > 0 ? `${fmt(histBest(e.name))} kg` : "No PR yet"}</p>
          {!e.skipped && <>
            {e.sets.map((s, si) => (
              <div key={si} className="mb-3 bg-zinc-950/60 rounded-xl p-2">
                <div className="flex items-center gap-2 mb-2 text-xs">
                  <span className="text-zinc-400 font-semibold">Set {si + 1}</span>
                  {s.done && <span className="text-cyan-400">1RM {fmt(e1rm(s.w, s.r, e.bw))}</span>}
                  {s.pr && <b className="text-amber-400">NEW PR!</b>}
                  <button onClick={() => upd(ei, si, { done: !s.done })} className={`ml-auto h-10 px-4 rounded-xl flex items-center gap-1 font-semibold text-sm ${s.done ? "bg-emerald-400 text-zinc-950" : "bg-zinc-800"}`}><Check size={18} />{s.done ? "Done" : "Mark done"}</button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Stepper label={e.bw ? "+kg" : "kg"} value={s.w} step={2.5} onChange={(v) => upd(ei, si, { w: v })} />
                  <Stepper label="reps" value={s.r} step={1} onChange={(v) => upd(ei, si, { r: v })} />
                </div>
              </div>
            ))}
            <div className="flex gap-2 mt-2"><Ghost onClick={() => addSet(ei)} className="!py-1.5">+ Add set</Ghost><Ghost onClick={() => delSet(ei)} className="!py-1.5">Remove set</Ghost></div></>}
        </Card>
      ))}
      <select className="w-full bg-zinc-800 rounded-xl p-3 text-sm" value="" onChange={(e) => { addEx(e.target.value === "__c" ? prompt("Exercise name") : e.target.value); }}>
        <option value="">+ Add exercise…</option>{LIFTS.map((l) => <option key={l}>{l}</option>)}<option value="__c">Custom…</option></select>
      <div className="flex gap-2"><Ghost className="flex-1" onClick={() => setSession(null)}>Discard</Ghost><Primary className="flex-1" onClick={() => setWrap(true)}>Finish</Primary></div>
      {wrap && <Wrap secs={elapsed} canSave={!!session.tplId} onClose={() => setWrap(false)} onSave={finish} />}
    </div>
  );
}
function Wrap({ secs, canSave, onClose, onSave }) {
  const [dur, setDur] = useState(secs >= 60 ? Math.round(secs / 60) : 45), [intensity, setI] = useState("Moderate"), [note, setNote] = useState(""), [saveTpl, setSaveTpl] = useState(true);
  return (
    <Modal title="Wrap up" onClose={onClose}>
      <div className="space-y-4">
        <div><label className="text-sm text-zinc-400">Duration (min)</label><Input className="w-full" type="number" value={dur} onChange={(e) => setDur(+e.target.value)} /></div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{INTENSITY.map((i) => <button key={i} onClick={() => setI(i)} className={`py-2 rounded-lg text-xs ${intensity === i ? "bg-emerald-400 text-zinc-950 font-bold" : "bg-zinc-800"}`}>{i}</button>)}</div>
        <Input className="w-full" placeholder="Note for the feed (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        {canSave && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={saveTpl} onChange={(e) => setSaveTpl(e.target.checked)} className="accent-emerald-400" />Save changes back to template</label>}
        <Primary className="w-full" onClick={() => onSave({ intensity, note, duration: dur, saveTpl: canSave && saveTpl })}>Log workout</Primary>
      </div>
    </Modal>
  );
}


/* ---------- Profile dashboard ---------- */
function ProfileTab({ me, profile, workouts, rows, crown, templates, onDeploy, onProfile }) {
  const last = workouts.filter((w) => w.uid === me.uid)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0))[0];
  const leader = rows.find((r) => r.uid === crown.uid);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-emerald-400 font-bold">Your training overview</p>
          <h1 className="text-3xl sm:text-4xl font-black mt-1">Welcome back, {profile.name}</h1>
          <p className="text-sm text-zinc-400 mt-1">Every session moves you forward.</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-full px-3 py-2">
          <Flame size={15} className="text-amber-400" /> {me.streak} day streak
        </div>
      </div>

      <div>
        <Card>
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold">Last session</p>
            <Timer size={17} className="text-cyan-400" />
          </div>
          {last ? <>
            <p className="text-xl font-black">{last.title}</p>
            <p className="text-xs text-zinc-400 mt-1">{last.date} · {last.duration || 0} min · {last.intensity || "—"}</p>
            <div className="mt-4 bg-zinc-950 rounded-xl p-3">
              <div className="text-xl font-black text-emerald-400">{last.exercises?.length || 0}</div>
              <div className="text-xs text-zinc-500">Exercises</div>
            </div>
            {last.exercises?.length > 0 && <p className="text-xs text-zinc-400 mt-3">{last.exercises.map((e) => e.name).join(" · ")}</p>}
          </> : <p className="text-sm text-zinc-500">No sessions yet. Pick a template below to get started.</p>}
        </Card>
      </div>

      <Card className="!border-amber-400/40 bg-gradient-to-br from-zinc-900 to-amber-950/20">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-amber-400/10 flex items-center justify-center text-2xl">👑</div>
          <div className="flex-1 min-w-0">
            <p className="text-xs uppercase tracking-wider text-amber-400 font-bold">Current leader</p>
            {leader ? <button className="font-black text-lg hover:text-amber-300" onClick={() => onProfile(leader.uid)}>{leader.profile?.name}</button> : <p className="font-bold">No champion yet</p>}
            {leader && <p className="text-xs text-zinc-400">{fmt(leader.score)} points · {leader.total} sessions · {leader.streak} day streak</p>}
          </div>
          {leader && <Avatar p={leader.profile} size="w-12 h-12" text="text-2xl" />}
        </div>
      </Card>

      <div className="flex items-end justify-between gap-3">
        <div><p className="text-xs uppercase tracking-wider text-emerald-400 font-bold">Ready when you are</p><h2 className="text-xl font-black mt-1">Today's workouts</h2></div>
        <button onClick={() => onDeploy()} className="text-xs text-zinc-400 underline">Freestyle workout</button>
      </div>
      {templates.length ? <div className="grid sm:grid-cols-2 gap-3">
        {templates.map((t) => (
          <Card key={t.id} className="flex flex-col">
            <div className="flex items-center gap-2 mb-2">
              <span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color] || "bg-emerald-400"}`} />
              <b className="flex-1">{t.name}</b>
              <span className="text-xs text-zinc-400">{t.split}</span>
            </div>
            <p className="text-xs text-zinc-400 mb-4">{t.exercises?.length || 0} exercises · {t.exercises?.reduce((n, e) => n + (+e.sets || 0), 0) || 0} total sets</p>
            <div className="text-xs text-zinc-500 mb-4">{(t.exercises || []).map((e) => e.name).join(" · ")}</div>
            <Primary className="w-full mt-auto flex items-center justify-center gap-2" onClick={() => onDeploy(t)}><Play size={16} />Start workout</Primary>
          </Card>
        ))}
      </div> : <Card><p className="text-sm text-zinc-400">You haven't created any templates yet.</p><Primary className="mt-3" onClick={() => onDeploy("templates")}>Create your first template</Primary></Card>}
    </div>
  );
}


/* ---------- Templates tab ---------- */
function TemplatesTab({ uid, templates, onDeploy }) {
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
      {edit && <TemplateEditor t={edit} onClose={() => setEdit(null)} onSave={async (t) => { const { id, ...r } = t; id ? await setDoc(doc(priv(uid), id), r) : await addDoc(priv(uid), r); setEdit(null); }} />}
    </div>
  );
}
function TemplateEditor({ t, onSave, onClose }) {
  const [d, setD] = useState(t);
  const setE = (i, p) => setD({ ...d, exercises: d.exercises.map((e, j) => (j === i ? { ...e, ...p } : e)) });
  return (
    <Modal title="Template" onClose={onClose}>
      <div className="space-y-3">
        <Input className="w-full" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
        <select className="w-full bg-zinc-800 rounded-lg p-2 text-sm" value={d.split} onChange={(e) => setD({ ...d, split: e.target.value })}>{SPLITS.map((s) => <option key={s}>{s}</option>)}</select>
        <div className="flex gap-2">{TAGS.map((c) => <button key={c} onClick={() => setD({ ...d, color: c })} className={`w-7 h-7 rounded-full ${TAGCLS[c]} ${d.color === c ? "ring-2 ring-white" : ""}`} />)}</div>
        {d.exercises.map((e, i) => (
          <div key={i} className="bg-zinc-900 rounded-xl p-3 space-y-2">
            <div className="flex gap-2">
              <Input className="flex-1 min-w-0" list="lifts" value={e.name} onChange={(ev) => setE(i, { name: ev.target.value })} />
              <button className="p-2" onClick={() => setD({ ...d, exercises: d.exercises.filter((_, j) => j !== i) })}><X size={18} className="text-rose-400" /></button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[11px] text-zinc-400">
              {[["Sets", "sets"], ["Reps", "reps"], ["Weight (kg)", "weight"]].map(([l, k]) => <label key={k}>{l}<Input type="number" inputMode="decimal" className="w-full mt-1" value={e[k]} onChange={(ev) => setE(i, { [k]: +ev.target.value })} /></label>)}
            </div>
          </div>
        ))}
        <datalist id="lifts">{LIFTS.map((l) => <option key={l} value={l} />)}</datalist>
        <Ghost className="w-full" onClick={() => setD({ ...d, exercises: [...d.exercises, ex("Squat")] })}>+ Add exercise</Ghost>
        <Primary className="w-full" onClick={() => onSave(d)}>Save template</Primary>
      </div>
    </Modal>
  );
}

/* ---------- Calendar tab ---------- */
function CalendarTab({ uid, workouts, profiles, templates, goal, onDeploy, onProfile }) {
  const [m, setM] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  const [scope, setScope] = useState("me"), [sel, setSel] = useState(today());
  const ym = iso(m).slice(0, 7);
  const inMonth = workouts.filter((w) => w.date.startsWith(ym));
  const mine = inMonth.filter((w) => w.uid === uid);
  const st = useMemo(() => computeStats(uid, profiles[uid], workouts), [uid, profiles, workouts]);
  const first = m.getDay(), n = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
  const goalN = 4 * goal;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 text-center">
        {[["This month", mine.length, "text-emerald-400"], ["Streak", st.streak, "text-amber-400"], ["PRs", mine.reduce((a, w) => a + (w.prs || 0), 0), "text-cyan-400"]].map(([l, v, c]) => <Card key={l}><div className={`text-2xl font-black ${c}`}>{v}</div><div className="text-xs text-zinc-400">{l}</div></Card>)}
      </div>
      <div><div className="flex justify-between text-xs text-zinc-400 mb-1"><span>Monthly goal</span><span>{mine.length}/{goalN}</span></div>
        <div className="h-2 bg-zinc-800 rounded-full overflow-hidden"><div className="h-full bg-emerald-400" style={{ width: `${Math.min(100, (mine.length / goalN) * 100)}%` }} /></div></div>
      <div className="flex items-center gap-2">
        <Ghost onClick={() => setM(new Date(m.getFullYear(), m.getMonth() - 1, 1))}>‹</Ghost>
        <b className="flex-1 text-center">{m.toLocaleString("default", { month: "long", year: "numeric" })}</b>
        <Ghost onClick={() => setM(new Date(m.getFullYear(), m.getMonth() + 1, 1))}>›</Ghost>
        <Ghost onClick={() => { const t = new Date(); setM(new Date(t.getFullYear(), t.getMonth(), 1)); setSel(today()); }}>Today</Ghost></div>
      <div className="flex gap-2">{[["me", "My workouts"], ["squad", "Squad view"]].map(([k, l]) => <button key={k} onClick={() => setScope(k)} className={`flex-1 py-2 rounded-lg text-sm ${scope === k ? "bg-emerald-400 text-zinc-950 font-bold" : "bg-zinc-800"}`}>{l}</button>)}</div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-zinc-500">{["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <div key={i}>{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} />;
          const ws = inMonth.filter((w) => w.date === d && (scope === "squad" || w.uid === uid));
          return (
            <button key={d} onClick={() => setSel(d)} className={`aspect-square rounded-lg p-1 flex flex-col items-center justify-between text-xs ${sel === d ? "ring-2 ring-emerald-400" : ""} ${d === today() ? "bg-zinc-800" : "bg-zinc-900"} ${scope === "me" && ws.length ? "!bg-emerald-400/20" : ""}`}>
              <span className="text-zinc-300">{+d.slice(8)}</span>
              {scope === "me" ? (ws[0] && <span className="text-[9px] text-emerald-400 leading-none truncate max-w-full">{ws[0].split}{ws.some((w) => w.prs) && "★"}</span>)
                : <div className="flex flex-wrap justify-center gap-px">{[...new Set(ws.map((w) => w.uid))].slice(0, 4).map((u) => <span key={u} className="text-[9px]">{profiles[u]?.emoji}</span>)}</div>}
            </button>
          );
        })}
      </div>
      <Card>
        <div className="flex items-center mb-3"><b>{sel}</b><Primary className="ml-auto !py-1.5" onClick={() => onDeploy(sel)}>Quick-deploy for this date</Primary></div>
        {workouts.filter((w) => w.date === sel).map((w) => (
          <div key={w.id} className="border-t border-zinc-800 py-2 text-sm"><button className="flex items-center gap-2" onClick={() => onProfile(w.uid)}><Avatar p={profiles[w.uid]} size="w-6 h-6" text="text-xs" /><b>{profiles[w.uid]?.name}</b></button>
            <div className="text-zinc-300">{w.title} · {w.duration}min · {w.intensity}{w.prs > 0 && <span className="text-amber-400"> · {w.prs} PR ★</span>}</div>
            <div className="text-xs text-zinc-400">{w.exercises.map((e) => e.name).join(", ")}</div>{w.note && <div className="text-xs italic text-zinc-500">"{w.note}"</div>}</div>
        ))}
        {!workouts.some((w) => w.date === sel) && <p className="text-sm text-zinc-500">No workouts logged this day.</p>}
        <div className="flex flex-wrap gap-2 mt-2">{templates.slice(0, 4).map((t) => <button key={t.id} onClick={() => onDeploy(sel)} className="text-xs px-2 py-1 rounded-full bg-zinc-800">{t.name}</button>)}</div>
      </Card>
    </div>
  );
}

/* ---------- Leaderboard ---------- */
function LeaderboardTab({ uid, rows, end, crown, onProfile }) {
  const [view, setView] = useState("score"), [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(false), [draft, setDraft] = useState("");
  const iAmKing = crown.uid === uid;
  const king = rows.find((r) => r.uid === crown.uid);
  const saveTitle = async () => {
    await setDoc(doc(pub("settings"), "champion"), { uid, title: draft.trim().slice(0, 40) });
    setEditTitle(false);
  };
  const key = { score: "score", cons: "consistency", growth: "growthScore" }[view];
  const sorted = [...rows].sort((a, b) => b[key] - a[key]);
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
          <div className="text-xs text-amber-400">👑 Reigning champion</div>
          <div className="font-black text-xl">{king.profile?.name}</div>
          {crown.title && <div className="text-amber-300 italic">"{crown.title}"</div>}
          {iAmKing && !editTitle && (
            <button className="text-xs underline text-zinc-400 mt-1" onClick={() => { setDraft(crown.title); setEditTitle(true); }}>
              {crown.title ? "Change your title" : "Set your title"}
            </button>
          )}
          {iAmKing && editTitle && (
            <div className="flex gap-2 mt-2">
              <Input className="flex-1" maxLength={40} placeholder="e.g. Iron Warden of Room 12" value={draft} onChange={(e) => setDraft(e.target.value)} />
              <Primary onClick={saveTitle}>Save</Primary>
            </div>
          )}
          {iAmKing && <p className="text-[11px] text-zinc-500 mt-1">Your title resets if someone takes #1.</p>}
        </Card>
      )}
      <div className="flex gap-2">{[["score", "Overall"], ["cons", "Most consistent"], ["growth", "Most growth"]].map(([k, l]) => <button key={k} onClick={() => setView(k)} className={`flex-1 py-2 rounded-lg text-xs ${view === k ? "bg-emerald-400 text-zinc-950 font-bold" : "bg-zinc-800"}`}>{l}</button>)}</div>
      <div className="grid grid-cols-3 gap-2 items-end">
        {[1, 0, 2].map((i) => sorted[i] && (
          <button key={i} onClick={() => onProfile(sorted[i].uid)} className={`bg-zinc-900 rounded-2xl p-3 text-center border ${i === 0 ? "border-amber-400 pb-8" : "border-zinc-800"}`}>
            <div className="text-xl">{["🥇", "🥈", "🥉"][i]}</div><Avatar p={sorted[i].profile} size="w-12 h-12 mx-auto" text="text-2xl" />
            <div className="text-sm font-semibold truncate">{sorted[i].profile?.name}</div><div className="text-xs text-emerald-400">{fmt(sorted[i][key])} pts</div></button>
        ))}
      </div>
      <Card className="overflow-x-auto !p-2 sm:!p-4"><table className="w-full text-sm"><thead><tr className="text-zinc-400 text-xs text-left"><th>#</th><th>Name</th><th>Wkts</th><th className="hidden sm:table-cell">Streak</th><th>Growth</th><th className="hidden sm:table-cell">PRs</th><th>Score</th></tr></thead>
        <tbody>{sorted.map((r, i) => (
          <tr key={r.uid} className="border-t border-zinc-800 cursor-pointer" onClick={() => onProfile(r.uid)}>
            <td className="py-2">{i + 1}</td><td className="pr-2 max-w-[9rem]"><div className="truncate">{r.profile?.name}</div><div className="sm:hidden text-[10px] text-zinc-500">🔥{r.streak} · {r.prs} PRs</div>{r.uid === crown.uid && <span className="text-amber-400 text-xs">👑 {crown.title}</span>} {r.uid === uid && <span className="text-[10px] bg-emerald-400 text-zinc-950 rounded px-1">YOU</span>}</td>
            <td>{r.total}</td><td className="hidden sm:table-cell">{r.streak}</td><td>{fmt(r.growth, 1)}%</td><td className="hidden sm:table-cell">{r.prs}</td><td className="font-bold text-emerald-400">{fmt(r[key])}</td></tr>))}</tbody></table></Card>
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
  const [templates, setTemplates] = useState([]);
  const [end, setEnd] = useState(defaultEnd());
  const [tab, setTab] = useState("profile");
  const [deployDate, setDeployDate] = useState(null);
  const [deployTemplate, setDeployTemplate] = useState(null);
  const [account, setAccount] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [champ, setChamp] = useState(undefined);

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);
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
    const u3 = onSnapshot(priv(user.uid), (s) => setTemplates(s.docs.map((d) => ({ id: d.id, ...d.data() }))));
    const u4 = onSnapshot(doc(pub("settings"), "challenge"), (s) => s.exists() && setEnd(s.data().semesterEnd));
    const u5 = onSnapshot(doc(pub("settings"), "champion"), (s) => setChamp(s.exists() ? s.data() : null));
    return () => [u1, u2, u3, u4, u5].forEach((f) => f());
  }, [user?.uid]);

  const rows = useMemo(() => (profiles ? Object.keys(profiles).map((id) => computeStats(id, profiles[id], workouts)) : []), [profiles, workouts]);

  const topRow = useMemo(() => [...rows].sort((a, b) => b.score - a.score)[0], [rows]);
  const topUid = topRow && topRow.score > 0 ? topRow.uid : null;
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
    setDeployTemplate(isTemplate ? templateOrDate : null);
    setDeployDate(isTemplate ? (maybeDate || today()) : (templateOrDate || today()));
    setTab("workout");
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 pb-28 overflow-x-hidden">
      <header className="sticky top-0 z-40 h-14 bg-zinc-950/95 backdrop-blur border-b border-zinc-800 flex items-center px-4 gap-4">
        <img src="/logo.png" alt="" className="h-8 w-auto" /><b className="font-black">Sieben</b>
        {tab === "workout" && <button onClick={() => setTab("profile")} className="text-xs text-emerald-400 font-semibold">← Dashboard</button>}
        <nav className="hidden md:flex gap-1 ml-6">{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-sm ${tab === k ? "bg-zinc-800 text-emerald-400" : "text-zinc-400"}`}>{l}</button>)}</nav>
        <button className="ml-auto flex items-center gap-2" onClick={() => setAccount(true)}><span className="text-sm text-zinc-300 hidden sm:block">{profile.name}</span><Avatar p={profile} size="w-8 h-8" text="text-base" /></button>
      </header>
      <main className="max-w-3xl mx-auto p-3 sm:p-4">
        {tab === "profile" && <ProfileTab me={me} profile={profile} workouts={workouts} rows={rows} crown={crown} templates={templates} onDeploy={deploy} onProfile={(id) => setDrawer(id)} />}
        {tab === "workout" && <WorkoutTab uid={user.uid} templates={templates} workouts={workouts} profile={profile} initialDate={deployDate} initialTemplate={deployTemplate} onTemplateStarted={() => setDeployTemplate(null)} />}
        {tab === "templates" && <TemplatesTab uid={user.uid} templates={templates} onDeploy={deploy} />}
        {tab === "calendar" && <CalendarTab uid={user.uid} workouts={workouts} profiles={profiles} templates={templates} goal={profile.weeklyGoal} onDeploy={deploy} onProfile={(id) => setDrawer(id)} />}
        {tab === "board" && <LeaderboardTab uid={user.uid} rows={rows} end={end} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "feed" && <FeedTab uid={user.uid} workouts={workouts} profiles={profiles} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "stats" && <StatsTab me={me} rows={rows} />}
      </main>
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-zinc-950 border-t border-zinc-800 grid grid-cols-4 pb-[env(safe-area-inset-bottom)]">
        {TABS.map(([k, l, I]) => <button key={k} onClick={() => setTab(k)} className={`py-3 flex flex-col items-center gap-0.5 text-[10px] ${tab === k ? "text-emerald-400" : "text-zinc-500"}`}><I size={20} />{l}</button>)}
      </nav>
      {account && <AccountModal user={user} profile={profile} onClose={() => setAccount(false)} />}
      {drawer && rows.find((r) => r.uid === drawer) && <ProfileDrawer row={rows.find((r) => r.uid === drawer)} workouts={workouts} onClose={() => setDrawer(null)} />}
    </div>
  );
}