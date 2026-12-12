import React, { useState, useEffect, useMemo } from "react";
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
  CalendarDays, Trophy, BarChart3, LayoutList, Plus, Minus, Check,
  Trash2, Copy, Pencil, X, Flame, Star, Play, LogOut, UserCircle, Timer,
} from "lucide-react";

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

const LOCAL_DB_NAME = "sieben-workout-cache";
const LOCAL_DB_VERSION = 1;
const openLocalWorkoutDB = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === "undefined") {
    return reject(new Error("IndexedDB unavailable"));
  }
  const request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
  request.onupgradeneeded = () => {
    const localDb = request.result;
    if (!localDb.objectStoreNames.contains("drafts")) {
      localDb.createObjectStore("drafts", { keyPath: "key" });
    }
    if (!localDb.objectStoreNames.contains("outbox")) {
      localDb.createObjectStore("outbox", { keyPath: "key" });
    }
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
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    localDb.close();
  } catch (err) {
    try {
      localStorage.setItem(`sieben:${storeName}:${key}`, JSON.stringify(value));
    } catch (fallbackErr) {
      console.error("Local workout save failed", err, fallbackErr);
      throw fallbackErr;
    }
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
    if (result !== null) {
      return result;
    }
  } catch (err) {
    console.warn("IndexedDB read fallback", err);
  }
  try {
    const raw = localStorage.getItem(`sieben:${storeName}:${key}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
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
    const prefix = `sieben:${storeName}:`;
    const fallbackValues = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) {
          fallbackValues.push(JSON.parse(localStorage.getItem(key)));
        }
      }
    } catch {}
    return [...result, ...fallbackValues];
  } catch (err) {
    console.warn("Could not read local outbox", err);
    const prefix = `sieben:${storeName}:`;
    const values = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) {
          values.push(JSON.parse(localStorage.getItem(key)));
        }
      }
    } catch {}
    return values;
  }
};

const localDelete = async (storeName, key) => {
  try {
    const localDb = await openLocalWorkoutDB();
    await new Promise((resolve, reject) => {
      const tx = localDb.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    localDb.close();
  } catch (err) {
    console.warn("Local delete fallback", err);
  }
  try {
    localStorage.removeItem(`sieben:${storeName}:${key}`);
  } catch {}
};

const syncWorkoutOutboxItem = async (item) => {
  const { uid, key, workoutData, editingId, templateId, templateExercises } = item;
  if (editingId) {
    await updateDoc(doc(pub("workouts"), editingId), workoutData);
  } else {
    const existingDocs = await getDocs(query(pub("workouts"), where("uid", "==", uid)));
    const sameDay = existingDocs.docs.find((d) => d.data().date === workoutData.date);
    if (sameDay) {
      if (sameDay.data().clientSaveId !== workoutData.clientSaveId) {
        throw new Error("A workout already exists for this date.");
      }
    } else {
      const workoutRef = doc(pub("workouts"), `${uid}_${workoutData.date}`);
      await runTransaction(db, async (tx) => {
        const existing = await tx.get(workoutRef);
        if (existing.exists()) {
          if (existing.data().clientSaveId !== workoutData.clientSaveId) {
            throw new Error("A workout already exists for this date.");
          }
        } else {
          tx.set(workoutRef, { ...workoutData, reactions: {}, createdAt: Date.now() });
        }
      });
    }
  }
  if (templateId && templateExercises) {
    await updateDoc(doc(priv(uid), templateId), { exercises: templateExercises });
  }
  await localDelete("outbox", key);
};

const APP_STYLES = `
  :root {
    color-scheme: dark;
    --bg-canvas: #090a0a;
    --bg-surface: #111312;
    --bg-elevated: #171a19;
    --bg-input: #0c0e0d;
    --border-subtle: rgba(255, 255, 255, 0.075);
    --border-strong: rgba(255, 255, 255, 0.14);
    --text-primary: #f4f6f5;
    --text-secondary: #89948d;
    --accent: #4ade80;
    --accent-soft: #86efac;
    --ease-expo: cubic-bezier(0.16, 1, 0.3, 1);
    --ease-spring: cubic-bezier(0.22, 1.32, 0.36, 1);
  }
  body {
    background: var(--bg-canvas);
    color: var(--text-primary);
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  .app-shell {
    background: var(--bg-canvas);
    color: var(--text-primary);
    min-height: 100vh;
  }
  .app-header {
    background: rgba(9, 10, 10, 0.86) !important;
    border-color: var(--border-subtle) !important;
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
  }
  .app-brand {
    letter-spacing: -0.045em;
  }
  .app-main {
    max-width: 960px !important;
    padding: 24px 18px 44px !important;
  }
  .view-enter {
    animation: view-fade-slide 0.28s var(--ease-expo) both;
  }
  @keyframes view-fade-slide {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .tactile {
    position: relative;
    transition: transform 0.14s var(--ease-spring), background-color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
    will-change: transform;
  }
  .tactile:active:not(:disabled) {
    transform: translateY(1.5px) scale(0.965);
  }
  .app-card {
    background: var(--bg-surface) !important;
    border: 1px solid var(--border-subtle) !important;
    border-radius: 16px !important;
    transition: border-color 0.2s ease;
  }
  .app-card:hover {
    border-color: rgba(255, 255, 255, 0.12) !important;
  }
  .app-primary {
    background: #132519 !important;
    color: var(--accent-soft) !important;
    border: 1px solid rgba(74, 222, 128, 0.38) !important;
    border-radius: 12px !important;
    box-shadow: 0 2px 0 rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(134, 239, 172, 0.16);
  }
  .app-primary:hover:not(:disabled) {
    background: #183020 !important;
    border-color: rgba(74, 222, 128, 0.62) !important;
  }
  .app-primary:active:not(:disabled) {
    transform: translateY(2px) scale(0.975);
    box-shadow: 0 0 0 rgba(0, 0, 0, 0.5), inset 0 2px 4px rgba(0, 0, 0, 0.35);
  }
  .app-secondary {
    background: var(--bg-elevated) !important;
    color: #dfe6e1 !important;
    border: 1px solid var(--border-subtle) !important;
    border-radius: 12px !important;
    box-shadow: 0 2px 0 rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
  .app-secondary:hover:not(:disabled) {
    background: #1f2321 !important;
    border-color: var(--border-strong) !important;
  }
  .app-secondary:active:not(:disabled) {
    transform: translateY(2px) scale(0.975);
    box-shadow: 0 0 0 rgba(0, 0, 0, 0.4), inset 0 2px 4px rgba(0, 0, 0, 0.35);
  }
  .app-input {
    background: var(--bg-input) !important;
    border: 1px solid rgba(255, 255, 255, 0.1) !important;
    border-radius: 11px !important;
    color: var(--text-primary) !important;
    transition: border-color 0.16s ease, box-shadow 0.16s ease;
  }
  .app-input:focus {
    border-color: rgba(134, 239, 172, 0.65) !important;
    box-shadow: 0 0 0 3px rgba(74, 222, 128, 0.12);
  }
  .app-nav {
    background: rgba(9, 10, 10, 0.94) !important;
    border-color: var(--border-subtle) !important;
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
  }
  .app-tab-active {
    color: var(--accent-soft) !important;
    background: rgba(74, 222, 128, 0.1) !important;
  }
  .app-muted {
    color: var(--text-secondary);
  }
  .app-kicker {
    color: var(--accent-soft);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }
  .app-title {
    color: var(--text-primary);
    letter-spacing: -0.04em;
  }
  .modal-backdrop {
    animation: modal-fade-in 0.2s var(--ease-expo) both;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }
  .modal-panel {
    background: #101211;
    border: 1px solid rgba(255, 255, 255, 0.1);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.7);
    animation: modal-spring-in 0.3s var(--ease-expo) both;
  }
  @keyframes modal-fade-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes modal-spring-in {
    from { opacity: 0; transform: translateY(18px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: #4ade80;
    box-shadow: 0 0 10px rgba(74, 222, 128, 0.75);
    animation: live-pulse 2s ease-in-out infinite;
  }
  .live-dot-paused {
    background: #fbbf24;
    box-shadow: 0 0 10px rgba(251, 191, 36, 0.5);
    animation: none;
  }
  @keyframes live-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.82); }
  }
  .progress-fill {
    transition: width 0.45s var(--ease-expo);
  }
  .app-exercise {
    position: relative;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 16px;
    overflow: hidden;
    transition: border-color 0.35s var(--ease-expo), box-shadow 0.4s var(--ease-expo), opacity 0.25s ease;
  }
  .app-exercise.exercise-complete {
    border-color: rgba(74, 222, 128, 0.78);
    box-shadow: 0 0 0 1px rgba(74, 222, 128, 0.22), 0 10px 32px rgba(34, 197, 94, 0.22), inset 0 0 24px rgba(34, 197, 94, 0.08);
  }
  .app-exercise.exercise-complete-pr {
    border-color: rgba(250, 204, 21, 0.92);
    box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.28), 0 10px 36px rgba(250, 204, 21, 0.3), inset 0 0 24px rgba(250, 204, 21, 0.1);
  }
  @keyframes set-log-tension-snap {
    0% { transform: scale(1); filter: brightness(1); box-shadow: 0 0 0 0 rgba(74, 222, 128, 0); }
    20% { transform: scale(0.87); filter: brightness(0.84); }
    44% { transform: scale(1.13); filter: brightness(1.65); box-shadow: 0 0 0 7px rgba(74, 222, 128, 0.24); }
    68% { transform: scale(0.97); filter: brightness(1.18); box-shadow: 0 0 0 14px rgba(74, 222, 128, 0); }
    85% { transform: scale(1.02); }
    100% { transform: scale(1); filter: brightness(1); box-shadow: 0 0 0 0 rgba(74, 222, 128, 0); }
  }
  @keyframes set-check-pop {
    0% { transform: scale(0.35) rotate(-25deg); opacity: 0; }
    60% { transform: scale(1.25) rotate(6deg); opacity: 1; }
    100% { transform: scale(1) rotate(0deg); opacity: 1; }
  }
  @keyframes strip-glow-sweep {
    0% { transform: translateX(-125%) skewX(-16deg); opacity: 0; }
    14% { opacity: 1; }
    80% { opacity: 0.9; }
    100% { transform: translateX(135%) skewX(-16deg); opacity: 0; }
  }
  @keyframes exercise-slam {
    0% { transform: translateY(0) scale(1); filter: brightness(1); }
    15% { transform: translateY(3px) scale(0.986); filter: brightness(0.92); }
    38% { transform: translateY(-16px) scale(1.025); filter: brightness(1.32); }
    60% { transform: translateY(5px) scale(0.985); filter: brightness(1.48); }
    78% { transform: translateY(-2px) scale(1.006); filter: brightness(1.1); }
    100% { transform: translateY(0) scale(1); filter: brightness(1); }
  }
  .exercise-feedback {
    animation: exercise-slam 0.76s var(--ease-expo);
    will-change: transform, filter;
  }
  .app-exercise.exercise-complete::after {
    content: "";
    pointer-events: none;
    position: absolute;
    z-index: 3;
    inset: 0;
    transform: translateX(-135%);
    background: linear-gradient(105deg, transparent 0%, rgba(220, 255, 229, 0.02) 30%, rgba(134, 239, 172, 0.26) 48%, rgba(220, 255, 229, 0.05) 64%, transparent 100%);
  }
  .app-exercise.exercise-feedback::after {
    animation: strip-glow-sweep 1s cubic-bezier(0.16, 0.72, 0.24, 1) both;
  }
  .app-exercise.exercise-complete-pr.exercise-feedback::after {
    background: linear-gradient(105deg, transparent 0%, rgba(255, 250, 205, 0.02) 30%, rgba(253, 224, 71, 0.38) 48%, rgba(255, 239, 140, 0.08) 64%, transparent 100%);
  }
  .app-set-head {
    display: grid;
    grid-template-columns: 40px minmax(72px, 1fr) minmax(56px, 1fr) 82px;
    gap: 8px;
    align-items: center;
    color: #77837b;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    padding: 0 8px 8px;
  }
  .app-set-row {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    display: grid;
    grid-template-columns: 40px minmax(72px, 1fr) minmax(56px, 1fr) 82px;
    gap: 8px;
    align-items: center;
    padding: 8px;
    border-radius: 11px;
    border-top: 1px solid rgba(255, 255, 255, 0.05);
    transition: background-color 0.22s ease;
  }
  .app-set-row-done {
    background: rgba(74, 222, 128, 0.06);
  }
  .app-set-row > * {
    position: relative;
    z-index: 1;
  }
  .app-set-row::after {
    content: "";
    pointer-events: none;
    position: absolute;
    z-index: 2;
    inset: 0;
    transform: translateX(-135%);
    background: linear-gradient(100deg, transparent 0%, rgba(134, 239, 172, 0.03) 32%, rgba(134, 239, 172, 0.32) 50%, rgba(220, 255, 229, 0.05) 66%, transparent 100%);
  }
  .app-set-row.set-row-feedback::after {
    animation: strip-glow-sweep 1s cubic-bezier(0.16, 0.72, 0.24, 1) both;
  }
  .set-log-success {
    animation: set-log-tension-snap 0.46s var(--ease-expo);
  }
  .set-log-success svg {
    animation: set-check-pop 0.36s var(--ease-spring);
  }
  .app-set-number {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: #1a1e1c;
    color: #9ca9a1;
    display: grid;
    place-items: center;
    font-size: 11px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }
  .app-set-row-done .app-set-number {
    background: rgba(74, 222, 128, 0.16);
    color: var(--accent-soft);
  }
  .app-stepper {
    min-width: 0;
  }
  .app-stepper input {
    width: 100%;
    min-width: 0;
    text-align: center;
    background: var(--bg-input);
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 9px;
    padding: 8px 3px;
    color: var(--text-primary);
    font-weight: 700;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
    outline: none;
  }
  .app-stepper input:focus {
    border-color: rgba(134, 239, 172, 0.6);
    box-shadow: 0 0 0 2px rgba(74, 222, 128, 0.14);
  }
  .app-weight-control {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }
  .app-weight-control input {
    flex: 1;
    width: 1%;
    min-width: 0;
    padding-left: 2px;
    padding-right: 2px;
  }
  .app-weight-control button {
    width: 24px;
    height: 36px;
    flex: 0 0 24px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: #151c17;
    color: var(--accent-soft);
    border: 1px solid rgba(74, 222, 128, 0.24);
    box-shadow: 0 2px 0 rgba(0, 0, 0, 0.45);
    transition: transform 0.12s var(--ease-spring), background-color 0.14s ease, box-shadow 0.12s ease;
  }
  .app-weight-control button:hover {
    background: #1d2d22;
  }
  .app-weight-control button:active {
    transform: translateY(1.5px) scale(0.9);
    box-shadow: 0 0 0 rgba(0, 0, 0, 0.4);
  }
  .app-done {
    background: #133922 !important;
    color: #86efac !important;
    border: 1px solid rgba(74, 222, 128, 0.5) !important;
  }
  .pr-badge-enter {
    animation: pr-pop 0.4s var(--ease-spring) both;
  }
  @keyframes pr-pop {
    from { opacity: 0; transform: translateX(-6px) scale(0.92); }
    to { opacity: 1; transform: translateX(0) scale(1); }
  }
  @keyframes pr-confetti-fall {
    0% {
      transform: translate3d(0, 0, 0) rotate(0deg) scale(0.4);
      opacity: 1;
    }
    22% {
      transform: translate3d(var(--cx), var(--cy), 0) rotate(180deg) scale(1.1);
      opacity: 1;
    }
    100% {
      transform: translate3d(calc(var(--cx) * 1.4), calc(var(--cy) + 340px), 0) rotate(var(--cr)) scale(0.8);
      opacity: 0;
    }
  }
  @keyframes pr-toast-pop {
    0% { opacity: 0; transform: translate(-50%, -22px) scale(0.88); }
    16% { opacity: 1; transform: translate(-50%, 0) scale(1.03); }
    26% { transform: translate(-50%, 0) scale(1); }
    84% { opacity: 1; transform: translate(-50%, 0) scale(1); }
    100% { opacity: 0; transform: translate(-50%, -14px) scale(0.95); }
  }
  .pr-confetti-piece {
    position: fixed;
    left: 50%;
    top: 30%;
    pointer-events: none;
    z-index: 120;
    border-radius: 2px;
    animation: pr-confetti-fall 2.1s cubic-bezier(0.16, 0.85, 0.3, 1) forwards;
  }
  .pr-toast {
    position: fixed;
    left: 50%;
    top: 76px;
    z-index: 121;
    pointer-events: none;
    animation: pr-toast-pop 2.5s var(--ease-expo) forwards;
  }
  @keyframes workout-button-burst {
    0% { transform: scale(1); opacity: 1; filter: brightness(1); }
    24% { transform: scale(1.04); filter: brightness(1.7); box-shadow: 0 0 0 12px rgba(74, 222, 128, 0.2), 0 0 44px rgba(74, 222, 128, 0.6); }
    58% { transform: scale(0.94); opacity: 0.78; filter: brightness(1.3); }
    100% { transform: scale(0.45); opacity: 0; filter: brightness(1.8); }
  }
  .workout-log-button-active {
    animation: workout-button-burst 0.56s var(--ease-expo) forwards !important;
    pointer-events: none;
  }
  .workout-success-screen {
    animation: success-screen-in 0.48s var(--ease-expo) both;
    background-image: radial-gradient(circle at 50% 10%, rgba(220, 255, 229, 0.36), transparent 42%), linear-gradient(155deg, #079849, #056932 68%, #03431f);
  }
  @keyframes success-screen-in {
    from { opacity: 0; transform: scale(1.04); filter: brightness(0.4) saturate(0.6); }
    to { opacity: 1; transform: scale(1); filter: brightness(1) saturate(1); }
  }
  @keyframes success-particle {
    0% { transform: translate(0, 0) scale(1.4) rotate(0deg); opacity: 0; }
    14% { opacity: 1; }
    44% { transform: translate(var(--sx), var(--sy)) scale(1.05) rotate(210deg); opacity: 0.95; }
    100% { transform: translate(0, 0) scale(0.05) rotate(480deg); opacity: 0; }
  }
  @keyframes finish-confetti-drop {
    0% { transform: translate3d(0, -30px, 0) rotate(0deg); opacity: 0; }
    10% { opacity: 1; }
    85% { opacity: 0.95; }
    100% { transform: translate3d(var(--dx), 105vh, 0) rotate(var(--rot)); opacity: 0; }
  }
  @keyframes success-ring-expand {
    0% { transform: scale(0.45); opacity: 0.85; }
    100% { transform: scale(2.4); opacity: 0; }
  }
  @keyframes success-tick-pop {
    0% { transform: scale(0.08) rotate(-30deg); opacity: 0; }
    58% { transform: scale(1.18) rotate(5deg); opacity: 1; }
    80% { transform: scale(0.95) rotate(-1deg); }
    100% { transform: scale(1) rotate(0deg); opacity: 1; }
  }
  @keyframes success-check-draw {
    to { stroke-dashoffset: 0; }
  }
  @keyframes success-rise {
    from { opacity: 0; transform: translateY(24px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  @keyframes strike-sweep {
    from { transform: scaleX(0); }
    to { transform: scaleX(1); }
  }
  .workout-success-particle {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: #effff2;
    box-shadow: 0 0 14px rgba(217, 255, 225, 0.9);
    animation: success-particle 1.15s var(--ease-expo) both;
  }
  .finish-confetti {
    position: fixed;
    top: -10px;
    pointer-events: none;
    z-index: 105;
    border-radius: 2px;
    animation: finish-confetti-drop var(--dur) cubic-bezier(0.2, 0.65, 0.3, 1) var(--delay) both;
  }
  .workout-success-ring {
    position: absolute;
    width: 112px;
    height: 112px;
    border-radius: 9999px;
    border: 2.5px solid rgba(234, 255, 239, 0.65);
    animation: success-ring-expand 1.05s 0.22s var(--ease-expo) both;
  }
  .workout-success-ring-2 {
    position: absolute;
    width: 112px;
    height: 112px;
    border-radius: 9999px;
    border: 2px solid rgba(253, 224, 71, 0.5);
    animation: success-ring-expand 1.25s 0.4s var(--ease-expo) both;
  }
  .workout-success-tick {
    animation: success-tick-pop 0.66s 0.14s var(--ease-spring) both;
  }
  .workout-success-check {
    stroke-dasharray: 72;
    stroke-dashoffset: 72;
    animation: success-check-draw 0.46s 0.56s var(--ease-expo) forwards;
  }
  .workout-success-heading {
    opacity: 0;
    animation: success-rise 0.62s 0.88s var(--ease-expo) forwards;
  }
  .workout-success-details {
    opacity: 0;
    animation: success-rise 0.62s 1.12s var(--ease-expo) forwards;
  }
  .workout-success-exercise {
    opacity: 0;
    animation: success-rise 0.45s var(--ease-expo) forwards;
  }
  .strike-line {
    position: relative;
    display: inline-block;
  }
  .strike-line::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 52%;
    height: 2px;
    background: #86efac;
    transform-origin: left center;
    transform: scaleX(0);
    animation: strike-sweep 0.42s var(--ease-expo) forwards;
    animation-delay: var(--strike-delay, 1.5s);
  }
  .workout-success-board {
    opacity: 0;
    animation: success-rise 0.65s 1.5s var(--ease-expo) forwards;
  }
  .workout-success-button {
    opacity: 0;
    animation: success-rise 0.55s 1.82s var(--ease-expo) forwards;
  }
  .app-mobile-nav {
    box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.35);
  }
  @media (max-width: 640px) {
    .app-main { padding: 16px 13px 32px !important; }
    .app-set-head, .app-set-row {
      grid-template-columns: 32px minmax(72px, 1fr) minmax(52px, 1fr) 70px;
      gap: 6px;
      padding-left: 5px;
      padding-right: 5px;
    }
    .app-set-number { width: 25px; height: 25px; }
    .app-weight-control button { width: 20px; flex: 0 0 20px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .view-enter, .modal-backdrop, .modal-panel, .live-dot, .exercise-feedback,
    .set-log-success, .set-log-success svg, .app-set-row.set-row-feedback::after,
    .app-exercise.exercise-feedback::after, .pr-badge-enter, .pr-confetti-piece, .pr-toast,
    .workout-success-screen, .workout-success-particle, .finish-confetti,
    .workout-success-ring, .workout-success-ring-2, .workout-success-tick,
    .workout-success-check, .workout-success-heading, .workout-success-details,
    .workout-success-exercise, .strike-line::after, .workout-success-board, .workout-success-button {
      animation-duration: 0.01ms !important;
      animation-delay: 0ms !important;
      transition-duration: 0.01ms !important;
    }
  }
`;

const EMOJIS = ["💪", "🔥", "🦍", "🐺", "🦁", "🏋️", "⚡", "🥇", "🐉", "🚀"];
const GRADS = [
  "from-emerald-400 to-cyan-500",
  "from-amber-400 to-rose-500",
  "from-fuchsia-500 to-indigo-500",
  "from-sky-400 to-blue-600",
  "from-lime-400 to-emerald-600",
  "from-orange-400 to-red-600",
];
const SPLITS = ["Push", "Pull", "Legs", "Upper", "Lower", "Full Body", "Calisthenics", "Cardio"];
const TAGS = ["emerald", "cyan", "amber", "rose", "violet", "sky"];
const TAGCLS = {
  emerald: "bg-emerald-400",
  cyan: "bg-cyan-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  violet: "bg-violet-400",
  sky: "bg-sky-400",
};
const EXERCISE_LIBRARY = {
  Push: [
    "Barbell Bench Press", "Dumbbell Bench Press", "Incline Barbell Press", "Incline Dumbbell Press", "Decline Bench Press",
    "Machine Chest Press", "Smith Machine Bench Press", "Push-up", "Weighted Push-up", "Chest Dip", "Cable Chest Fly",
    "Pec Deck", "Standing Overhead Press", "Seated Dumbbell Shoulder Press", "Arnold Press", "Machine Shoulder Press",
    "Dumbbell Lateral Raise", "Cable Lateral Raise", "Front Raise", "Reverse Pec Deck", "Triceps Pushdown",
    "Overhead Cable Triceps Extension", "Skull Crusher", "EZ-Bar French Press", "Close-Grip Bench Press", "Diamond Push-up",
  ],
  Pull: [
    "Conventional Deadlift", "Barbell Row", "Pendlay Row", "One-Arm Dumbbell Row", "Chest-Supported Row", "Seated Cable Row",
    "T-Bar Row", "Lat Pulldown", "Close-Grip Lat Pulldown", "Straight-Arm Pulldown", "Pull-up", "Chin-up", "Assisted Pull-up",
    "Face Pull", "Dumbbell Shrug", "Barbell Shrug", "Barbell Biceps Curl", "Dumbbell Biceps Curl", "Hammer Curl",
    "Preacher Curl", "Incline Dumbbell Curl", "Cable Curl", "Reverse Curl", "Wrist Curl", "Back Extension",
  ],
  Legs: [
    "Barbell Back Squat", "Front Squat", "Goblet Squat", "Smith Machine Squat", "Leg Press", "Hack Squat", "Bulgarian Split Squat",
    "Walking Lunge", "Reverse Lunge", "Leg Extension", "Romanian Deadlift", "Stiff-Leg Deadlift", "Lying Leg Curl",
    "Seated Leg Curl", "Nordic Curl", "Hip Thrust", "Glute Bridge", "Cable Kickback", "Standing Calf Raise",
    "Seated Calf Raise", "Adductor Machine", "Abductor Machine", "Step-up", "Sumo Deadlift",
  ],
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
const addDays = (s, n) => {
  const d = new Date(s + "T00:00:00");
  d.setDate(d.getDate() + n);
  return iso(d);
};
const e1rm = (w, r, bw) => {
  const e = bw ? 70 + (+w || 0) : +w || 0;
  return r <= 1 ? e : e * (1 + r / 30);
};
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : "0");
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const clockTime = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");

function parseCSVRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      row.push(cell);
      if (row.some((v) => String(v).trim())) {
        rows.push(row);
      }
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    if (row.some((v) => String(v).trim())) {
      rows.push(row);
    }
  }
  return rows;
}

function parseFitNotesSessions(csvText, fromDate = "2026-12-01") {
  const rows = parseCSVRows(csvText);
  if (rows.length < 2) {
    throw new Error("The CSV appears to be empty.");
  }
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => headers.indexOf(name.toLowerCase());
  const dateI = col("Date");
  const exerciseI = col("Exercise");
  const categoryI = col("Category");
  const weightI = col("Weight");
  const unitI = col("Weight Unit");
  const repsI = col("Reps");
  if ([dateI, exerciseI, weightI, repsI].some((i) => i < 0)) {
    throw new Error("This doesn't look like a FitNotes export. Required columns: Date, Exercise, Weight and Reps.");
  }
  const grouped = new Map();
  rows.slice(1).forEach((r) => {
    const date = (r[dateI] || "").trim();
    const name = (r[exerciseI] || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < fromDate || !name) {
      return;
    }
    const category = categoryI >= 0 ? (r[categoryI] || "Other").trim() || "Other" : "Other";
    const unit = unitI >= 0 ? (r[unitI] || "kgs").trim().toLowerCase() : "kgs";
    let weight = Number((r[weightI] || "0").trim().replace(",", "."));
    if (!Number.isFinite(weight)) {
      weight = 0;
    }
    if (unit === "lbs" || unit === "lb") {
      weight *= 0.45359237;
    }
    const reps = Math.max(0, Number((r[repsI] || "0").trim()) || 0);
    if (!grouped.has(date)) {
      grouped.set(date, new Map());
    }
    const byExercise = grouped.get(date);
    if (!byExercise.has(name)) {
      byExercise.set(name, { name, category, bw: false, skipped: false, sets: [] });
    }
    byExercise.get(name).sets.push({ w: Math.round(weight * 100) / 100, r: reps, done: true, pr: false });
  });
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, byExercise]) => {
      const exercises = [...byExercise.values()];
      const categories = [...new Set(exercises.map((e) => e.category).filter(Boolean))];
      const split = categories.includes("Legs") ? "Legs" : categories.includes("Back") ? "Pull" : categories.includes("Chest") ? "Push" : "Upper";
      const volume = exercises.reduce((sum, e) => sum + e.sets.reduce((v, st) => v + st.w * st.r, 0), 0);
      return {
        uid: null,
        date,
        title: categories.join(" + ") || "Imported workout",
        split,
        intensity: "Moderate",
        note: "Imported from FitNotes CSV. Original workout time and duration were not included in the export.",
        duration: 0,
        durationSeconds: 0,
        startedAt: null,
        endedAt: null,
        startClock: null,
        endClock: null,
        exercises,
        prs: 0,
        volume,
        importedFrom: "FitNotes",
      };
    });
}

const defaultEnd = () => {
  const n = new Date();
  let y = n.getFullYear();
  if (iso(n) > `${y}-05-10`) {
    y++;
  }
  return `${y}-05-10`;
};

function liftPeaks(workouts, baselines = {}) {
  const series = {};
  [...workouts]
    .sort((a, b) => a.date.localeCompare(b.date))
    .forEach((w) =>
      (w.exercises || []).forEach((e) => {
        const best = Math.max(0, ...(e.sets || []).filter((s) => s.done).map((s) => e1rm(s.w, s.r, e.bw)));
        if (best > 0) {
          (series[e.name] ||= []).push({ date: w.date, v: best });
        }
      })
    );
  return series;
}

function computeStats(uid, profile, all, allRestDays = []) {
  const mine = all.filter((w) => w.uid === uid);
  const workoutDates = new Set(mine.map((w) => w.date));
  const myRestDays = allRestDays.filter((r) => r.uid === uid && !workoutDates.has(r.date));
  const restDates = new Set(myRestDays.map((r) => r.date));
  const validRestDates = new Set(
    [...restDates].filter((date) => !restDates.has(addDays(date, -1)) && !restDates.has(addDays(date, 1)))
  );
  const dates = new Set([...workoutDates, ...validRestDates]);
  let streak = 0;
  let d = today();
  if (!dates.has(d)) {
    d = addDays(d, -1);
  }
  while (dates.has(d)) {
    streak++;
    d = addDays(d, -1);
  }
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
  return { uid, profile, total, streak, growth, prs, consistency, growthScore, score: consistency, series, dates, restDates: validRestDates };
}

const resizePhoto = (file, max = 192) => new Promise((res, rej) => {
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    const sq = Math.min(img.width, img.height);
    const c = document.createElement("canvas");
    c.width = c.height = max;
    c.getContext("2d").drawImage(img, (img.width - sq) / 2, (img.height - sq) / 2, sq, sq, 0, 0, max, max);
    URL.revokeObjectURL(url);
    res(c.toDataURL("image/jpeg", 0.82));
  };
  img.onerror = rej;
  img.src = url;
});

const Avatar = ({ p, size = "w-9 h-9", text = "text-lg" }) => p?.photo ? (
  <img src={p.photo} alt="" className={`${size} rounded-full object-cover shrink-0 ring-1 ring-white/15`} />
) : (
  <div className={`${size} ${text} rounded-full bg-gradient-to-br ${GRADS[p?.grad ?? 0]} flex items-center justify-center shrink-0 ring-1 ring-white/15`}>
    {p?.emoji || "💪"}
  </div>
);

const Card = ({ children, className = "" }) => (
  <div className={`app-card p-4 sm:p-5 ${className}`}>{children}</div>
);

const Btn = ({ children, className = "", ...p }) => (
  <button {...p} className={`tactile px-4 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-40 disabled:cursor-not-allowed ${className}`}>
    {children}
  </button>
);

const Primary = (p) => <Btn {...p} className={`app-primary ${p.className || ""}`} />;
const Ghost = (p) => <Btn {...p} className={`app-secondary ${p.className || ""}`} />;
const Input = (p) => <input {...p} className={`app-input px-3.5 py-2.5 text-base sm:text-sm outline-none ${p.className || ""}`} />;

const Modal = ({ title, onClose, children }) => (
  <div className="modal-backdrop fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
    <div className="modal-panel w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
      <div className="flex justify-between items-center mb-4 pb-3 border-b border-white/[0.07]">
        <h3 className="font-extrabold text-lg tracking-tight text-zinc-100">{title}</h3>
        <button onClick={onClose} className="tactile w-8 h-8 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] grid place-items-center text-zinc-400 hover:text-zinc-100">
          <X size={18} />
        </button>
      </div>
      {children}
    </div>
  </div>
);

const Heatmap = ({ dates }) => {
  const days = Array.from({ length: 84 }, (_, i) => addDays(today(), i - 83));
  return (
    <div className="grid grid-rows-7 grid-flow-col gap-1.5">
      {days.map((d) => (
        <div
          key={d}
          title={`${d}: ${dates.has(d) ? "trained" : "rest"}`}
          className={`w-3 h-3 rounded-[3px] ${dates.has(d) ? "bg-emerald-400" : "bg-zinc-800/80"}`}
        />
      ))}
    </div>
  );
};

function PRConfetti({ burst }) {
  if (!burst) {
    return null;
  }
  const colors = ["#facc15", "#fde047", "#4ade80", "#86efac", "#ffffff", "#fb923c"];
  const pieces = Array.from({ length: 56 }, (_, i) => {
    const angle = (Math.PI * 2 * i) / 56 + (i % 3) * 0.08;
    const dist = 70 + (i % 6) * 38;
    const cx = `${Math.round(Math.cos(angle) * dist)}px`;
    const cy = `${Math.round(Math.sin(angle) * dist - 90)}px`;
    const cr = `${(i % 2 === 0 ? 1 : -1) * (360 + (i % 5) * 140)}deg`;
    const w = i % 3 === 0 ? 9 : 7;
    const h = i % 2 === 0 ? 5 : 9;
    return { i, cx, cy, cr, w, h, color: colors[i % colors.length], delay: `${(i % 8) * 18}ms` };
  });
  return (
    <div key={burst.id} aria-live="polite">
      {pieces.map((p) => (
        <span
          key={p.i}
          className="pr-confetti-piece"
          style={{
            width: `${p.w}px`,
            height: `${p.h}px`,
            background: p.color,
            "--cx": p.cx,
            "--cy": p.cy,
            "--cr": p.cr,
            animationDelay: p.delay,
          }}
        />
      ))}
      <div className="pr-toast rounded-full bg-amber-400 text-zinc-950 px-4 py-2 font-black text-xs tracking-wider shadow-[0_10px_32px_rgba(250,204,21,0.45)] flex items-center gap-2 whitespace-nowrap">
        <span>★ NEW PR</span>
        <span className="opacity-75">·</span>
        <span>{burst.exercise} ({burst.weight} kg)</span>
      </div>
    </div>
  );
}

function StatsOverviewModal({ uid, workouts, restDays, me, goal, onClose }) {
  const ym = today().slice(0, 7);
  const mineMonth = workouts.filter((w) => w.uid === uid && w.date.startsWith(ym));
  const restMonth = restDays.filter((r) => r.uid === uid && r.date.startsWith(ym));
  const monthPRs = mineMonth.reduce((a, w) => a + (w.prs || 0), 0);
  const goalN = 4 * (goal || 4);
  return (
    <Modal title="Monthly overview" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2.5 text-center">
          {[
            ["This month", mineMonth.length, "text-emerald-400"],
            ["Rest days", restMonth.length, "text-sky-300"],
            ["Streak", me?.streak || 0, "text-amber-400"],
            ["PRs", monthPRs, "text-cyan-400"],
          ].map(([l, v, c]) => (
            <div key={l} className="rounded-2xl bg-[#161918] border border-white/[0.06] p-4">
              <div className={`text-3xl font-black tabular-nums ${c}`}>{v}</div>
              <div className="text-xs app-muted font-semibold mt-1">{l}</div>
            </div>
          ))}
        </div>
        <div>
          <div className="flex justify-between text-xs app-muted mb-1.5 font-semibold">
            <span>Monthly goal</span>
            <span className="tabular-nums text-zinc-200">{mineMonth.length}/{goalN}</span>
          </div>
          <div className="h-2 bg-zinc-800 rounded-full overflow-hidden">
            <div className="progress-fill h-full bg-emerald-400 rounded-full" style={{ width: `${Math.min(100, (mineMonth.length / goalN) * 100)}%` }} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AuthScreen() {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [mode, setMode] = useState("in");
  const [err, setErr] = useState("");
  const go = async () => {
    setErr("");
    try {
      if (mode === "in") {
        await signInWithEmailAndPassword(auth, email, pw);
      } else {
        await createUserWithEmailAndPassword(auth, email, pw);
      }
    } catch (e) {
      setErr(e.message.replace("Firebase: ", ""));
    }
  };
  return (
    <div className="min-h-screen bg-[#090a0a] text-zinc-100 flex items-center justify-center p-6">
      <style>{APP_STYLES}</style>
      <div className="w-full max-w-sm app-card p-6 sm:p-7 space-y-5 view-enter">
        <div className="text-center space-y-2">
          <img src="/logo.png" alt="Sieben" className="mx-auto h-20 w-auto" />
          <h1 className="text-3xl font-black tracking-tight">Sieben<span className="text-emerald-400">.</span></h1>
          <p className="app-muted text-sm">Show up. Get stronger. Beat your roommates.</p>
        </div>
        <div className="space-y-3">
          <Input className="w-full" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input className="w-full" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} />
        </div>
        {err && <p className="text-rose-400 text-xs bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">{err}</p>}
        <Primary className="w-full py-3" onClick={go}>{mode === "in" ? "Sign in" : "Create account"}</Primary>
        <button className="tactile w-full text-xs app-muted hover:text-zinc-200" onClick={() => setMode(mode === "in" ? "up" : "in")}>
          {mode === "in" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
        <div className="border-t border-white/[0.07] pt-4">
          <Ghost className="w-full" onClick={() => signInAnonymously(auth)}>Quick jump in (guest)</Ghost>
        </div>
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
    <div className="space-y-5">
      <Input className="w-full" placeholder="Display name" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
      <div className="flex items-center gap-4">
        <Avatar p={p} size="w-16 h-16" text="text-3xl" />
        <div className="flex flex-wrap gap-2">
          <label className="tactile app-secondary px-4 py-2.5 text-sm font-semibold cursor-pointer">
            Upload photo
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) {
                  setP({ ...p, photo: await resizePhoto(f) });
                }
              }}
            />
          </label>
          {p.photo && <Ghost onClick={() => setP({ ...p, photo: "" })}>Remove photo</Ghost>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {EMOJIS.map((e) => (
          <button
            key={e}
            onClick={() => setP({ ...p, emoji: e })}
            className={`tactile w-10 h-10 rounded-xl text-xl ${p.emoji === e ? "bg-zinc-800 ring-2 ring-emerald-400" : "bg-[#171a19] hover:bg-zinc-800"}`}
          >
            {e}
          </button>
        ))}
      </div>
      <div className="flex gap-2.5">
        {GRADS.map((g, i) => (
          <button
            key={i}
            onClick={() => setP({ ...p, grad: i })}
            className={`tactile w-8 h-8 rounded-full bg-gradient-to-br ${g} ${p.grad === i ? "ring-2 ring-white scale-110" : "opacity-80 hover:opacity-100"}`}
          />
        ))}
      </div>
      <div className="space-y-2">
        <label className="text-sm text-zinc-300 flex justify-between">
          <span>Weekly goal</span>
          <b className="text-emerald-400 tabular-nums">{p.weeklyGoal} sessions</b>
        </label>
        <input
          type="range"
          min="1"
          max="7"
          value={p.weeklyGoal}
          onChange={(e) => setP({ ...p, weeklyGoal: +e.target.value })}
          className="w-full accent-emerald-400"
        />
      </div>
      <div>
        <p className="text-sm text-zinc-300 mb-2">Starting 1RM in kg (optional)</p>
        <div className="grid grid-cols-3 gap-2">
          {["Bench Press", "Squat", "Deadlift"].map((k) => (
            <Input key={k} type="number" placeholder={k} value={p.baselines[k] ?? ""} onChange={(e) => setB(k, e.target.value)} />
          ))}
        </div>
      </div>
      <Primary className="w-full py-3" onClick={save}>Save profile</Primary>
    </div>
  );
}

function AccountModal({ user, profile, onClose }) {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [msg, setMsg] = useState("");
  const link = async () => {
    try {
      await linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, pw));
      setMsg("Linked. Your logs are safe.");
    } catch (e) {
      setMsg(e.message.replace("Firebase: ", ""));
    }
  };
  return (
    <Modal title="Account" onClose={onClose}>
      {user.isAnonymous ? (
        <div className="space-y-3 mb-6 pb-5 border-b border-white/[0.07]">
          <p className="text-sm app-muted">You're a guest. Link an email to keep your data on any device.</p>
          <Input className="w-full" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input className="w-full" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <Primary className="w-full" onClick={link}>Link email & password</Primary>
          {msg && <p className="text-xs text-amber-400">{msg}</p>}
        </div>
      ) : (
        <p className="text-xs app-muted mb-5 bg-white/[0.03] border border-white/[0.06] rounded-xl px-3.5 py-2.5">
          Signed in as <span className="text-zinc-200 font-semibold">{user.email}</span>
        </p>
      )}
      <h4 className="font-bold text-sm uppercase tracking-wider text-zinc-400 mb-3">Edit profile</h4>
      <Onboarding uid={user.uid} existing={profile} onDone={onClose} />
      <Ghost className="w-full mt-4 flex items-center justify-center gap-2 text-rose-300" onClick={() => signOut(auth)}>
        <LogOut size={16} /> Sign out
      </Ghost>
    </Modal>
  );
}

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
    if (!name || saving) {
      return;
    }
    const existing = [...LIFTS, ...customExercises.map((e) => e.name)].find((n) => n.toLowerCase() === name.toLowerCase());
    if (existing) {
      const saved = customExercises.find((e) => e.name.toLowerCase() === existing.toLowerCase());
      onAdd(existing, saved?.bw ?? BW_LIFTS.includes(existing));
      return;
    }
    setSaving(true);
    try {
      await setDoc(doc(priv(uid), `exercise_${exerciseKey(name)}`), {
        kind: "customExercise",
        name,
        category: customCategory,
        bw: customBw,
        createdAt: Date.now(),
      });
      onAdd(name, customBw);
    } catch (err) {
      console.error("Could not save custom exercise", err);
      window.alert("Could not save this exercise. Please try again.");
    } finally {
      setSaving(false);
    }
  };
  const pickerContent = (
    <div className="space-y-4">
      {embedded && (
        <div className="flex items-center justify-between">
          <p className="font-bold text-sm">Add an exercise</p>
          <button onClick={onClose} aria-label="Close exercise picker" className="tactile p-1.5 rounded-lg hover:bg-white/10 text-zinc-400">
            <X size={16} />
          </button>
        </div>
      )}
      <Input autoFocus className="w-full" placeholder="Search exercises…" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="grid grid-cols-3 gap-2">
        {["Push", "Pull", "Legs"].map((cat) => (
          <button
            key={cat}
            onClick={() => setCategory(cat)}
            className={`tactile rounded-xl py-2.5 text-sm font-bold ${category === cat ? "bg-[#132519] text-emerald-300 border border-emerald-400/40" : "bg-[#171a19] text-zinc-400 border border-white/[0.06]"}`}
          >
            {cat}
          </button>
        ))}
      </div>
      <div className="max-h-56 overflow-y-auto divide-y divide-white/[0.05] rounded-xl border border-white/[0.07] bg-[#0c0e0d]">
        {filtered.map((name) => (
          <button
            key={name}
            onClick={() => onAdd(name, BW_LIFTS.includes(name) || !!customExercises.find((e) => e.name === name)?.bw)}
            className="tactile w-full text-left px-3.5 py-3 text-sm flex items-center justify-between hover:bg-white/[0.04]"
          >
            <span className="font-medium text-zinc-200">{name}</span>
            <Plus size={15} className="text-emerald-300" />
          </button>
        ))}
        {!filtered.length && <p className="p-4 text-sm app-muted">No matching exercises in {category}.</p>}
      </div>
      <div className="border-t border-white/[0.08] pt-4 space-y-3">
        <div>
          <p className="font-bold text-sm">Create custom exercise</p>
          <p className="text-xs app-muted mt-0.5">Saved to your account and available in workouts and templates.</p>
        </div>
        <Input
          className="w-full"
          placeholder="Exercise name"
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") addCustom(); }}
        />
        <div className="grid grid-cols-3 gap-2">
          {["Push", "Pull", "Legs"].map((cat) => (
            <button
              key={cat}
              onClick={() => setCustomCategory(cat)}
              className={`tactile rounded-xl py-2 text-xs font-bold ${customCategory === cat ? "bg-[#132519] text-emerald-300 border border-emerald-400/40" : "bg-[#171a19] text-zinc-400 border border-white/[0.06]"}`}
            >
              {cat}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2.5 text-xs text-zinc-300 cursor-pointer">
          <input type="checkbox" checked={customBw} onChange={(e) => setCustomBw(e.target.checked)} className="accent-emerald-400 w-4 h-4" />
          Bodyweight exercise
        </label>
        <Primary className="w-full" disabled={!customName.trim() || saving} onClick={addCustom}>
          {saving ? "Saving…" : "Save & add exercise"}
        </Primary>
      </div>
    </div>
  );
  return embedded ? (
    <div className="rounded-2xl border border-white/10 bg-[#0d100f] p-4 mt-4 view-enter">{pickerContent}</div>
  ) : (
    <Modal title="Add exercise" onClose={onClose}>{pickerContent}</Modal>
  );
}

function WorkoutTab({
  uid, templates, customExercises = [], workouts, leaderboardRows = [], initialDate, initialTemplate,
  initialFreestyle = false, initialWorkout, recoveryDraft, onDraftRecovered, isActive = true,
  onTemplateStarted, onEditComplete, profile, onPauseChange,
}) {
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
  const [prBurst, setPrBurst] = useState(null);
  const [draftHydrating, setDraftHydrating] = useState(!!recoveryDraft);

  useEffect(() => {
    if (initialDate) {
      setDate(initialDate);
    }
  }, [initialDate]);

  useEffect(() => {
    if (!prBurst) {
      return;
    }
    const timer = setTimeout(() => setPrBurst(null), 2600);
    return () => clearTimeout(timer);
  }, [prBurst?.id]);

  useEffect(() => {
    if (!recoveryDraft?.session) {
      return;
    }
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
    if (draftHydrating || !session || editingId) {
      return;
    }
    const persist = () => localPut("drafts", uid, { session, savedAt: Date.now() }).catch((err) => console.error("Workout draft could not be saved locally", err));
    const timer = setTimeout(persist, 100);
    const checkpoint = setInterval(persist, 5000);
    window.addEventListener("pagehide", persist);
    return () => {
      clearTimeout(timer);
      clearInterval(checkpoint);
      window.removeEventListener("pagehide", persist);
    };
  }, [session, uid, editingId, draftHydrating]);

  useEffect(() => {
    if (!session || editingId || !session.startedAt || session.endedAt || session.pausedAt) {
      return;
    }
    const t = setInterval(() => {
      const now = Date.now();
      setClockNow(now);
      setElapsed(Math.max(0, Math.floor((now - session.startedAt - (session.pausedSeconds || 0) * 1000) / 1000)));
      setRest((r) => (r.left > 0 ? { ...r, left: r.left - 1 } : r));
    }, 1000);
    return () => clearInterval(t);
  }, [!!session, editingId, session?.startedAt, session?.endedAt, session?.pausedAt, session?.pausedSeconds]);

  const pauseWorkout = () => {
    if (!session || session.pausedAt || editingId) {
      return;
    }
    const now = Date.now();
    setElapsed(Math.max(0, Math.floor((now - session.startedAt - (session.pausedSeconds || 0) * 1000) / 1000)));
    setSession((old) => (old ? { ...old, pausedAt: now } : old));
    onPauseChange?.(true);
  };

  const resumeWorkout = () => {
    if (!session?.pausedAt) {
      return;
    }
    const pausedFor = Math.max(0, Math.floor((Date.now() - session.pausedAt) / 1000));
    setSession((old) => (old ? { ...old, pausedAt: null, pausedSeconds: (old.pausedSeconds || 0) + pausedFor } : old));
    onPauseChange?.(false);
  };

  useEffect(() => {
    if (!isActive && session && !editingId && !session.pausedAt && !session.endedAt) {
      pauseWorkout();
    }
  }, [isActive, !!session, session?.pausedAt, session?.endedAt, editingId]);

  const history = useMemo(() => workouts.filter((w) => w.uid === uid), [workouts, uid]);
  const histBest = (name) => Math.max(0, ...history.flatMap((w) => (w.exercises || []).filter((e) => e.name === name).flatMap((e) => (e.sets || []).filter((set) => set.done).map((set) => +set.w || 0))));

  const playPRSound = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        return;
      }
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      [659.25, 880, 1174.66].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.06);
        gain.gain.setValueAtTime(0.0001, now + i * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.11, now + i * 0.06 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.06 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.06);
        osc.stop(now + i * 0.06 + 0.27);
      });
      setTimeout(() => ctx.close().catch(() => {}), 700);
    } catch {}
  };

  const start = (t) => {
    if (session && !editingId) {
      if (!session.pausedAt) {
        pauseWorkout();
      }
      window.alert("You already have a workout in progress. Resume it or discard it before starting another.");
      return;
    }
    setEditingId(null);
    onPauseChange?.(false);
    const startedAt = Date.now();
    setElapsed(0);
    setClockNow(startedAt);
    setSession({
      startedAt,
      endedAt: null,
      pausedAt: null,
      pausedSeconds: 0,
      tplId: t?.id || null,
      title: t?.name || "Freestyle Session",
      split: t?.split || "Freestyle",
      date,
      exercises: (t?.exercises || []).map((e) => ({
        name: e.name,
        bw: !!e.bw,
        skipped: false,
        sets: Array.from({ length: e.sets }, () => ({ w: e.weight, r: e.reps, done: false, pr: false })),
      })),
    });
  };

  useEffect(() => {
    if (!initialWorkout) {
      return;
    }
    setEditingId(initialWorkout.id);
    setDate(initialWorkout.date);
    const savedSeconds = Math.max(0, +(initialWorkout.durationSeconds || ((initialWorkout.duration || 0) * 60)));
    setElapsed(savedSeconds);
    setClockNow(Date.now());
    setSession({
      startedAt: initialWorkout.startedAt || null,
      endedAt: initialWorkout.endedAt || null,
      durationSeconds: savedSeconds,
      tplId: null,
      title: initialWorkout.title || "Workout",
      split: initialWorkout.split || "Freestyle",
      date: initialWorkout.date,
      intensity: initialWorkout.intensity || "Moderate",
      note: initialWorkout.note || "",
      duration: initialWorkout.duration || 0,
      exercises: (initialWorkout.exercises || []).map((e) => ({
        ...e,
        skipped: false,
        sets: (e.sets || []).map((set) => ({ ...set, done: true, pr: !!set.pr })),
      })),
    });
  }, [initialWorkout]);

  useEffect(() => {
    if (initialTemplate && !initialWorkout) {
      start(initialTemplate);
      onTemplateStarted?.();
    } else if (initialFreestyle && !initialWorkout) {
      start(null);
      onTemplateStarted?.();
    }
  }, [initialTemplate, initialFreestyle, initialWorkout]);

  const upd = (ei, si, patch) => setSession((s) => {
    const exs = s.exercises.map((e, i) => (i !== ei ? e : {
      ...e,
      sets: e.sets.map((st, j) => {
        if (j !== si) {
          return st;
        }
        const n = { ...st, ...patch };
        if ("done" in patch && patch.done) {
          const mine = Math.max(0, ...e.sets.filter((x, k) => k !== si && x.pr).map((x) => +x.w || 0));
          n.pr = (+n.w || 0) > Math.max(histBest(e.name), mine) && histBest(e.name) > 0;
          setRest((r) => ({ ...r, left: r.preset }));
        }
        if (patch.done === false) {
          n.pr = false;
        }
        return n;
      }),
    }));
    return { ...s, exercises: exs };
  });

  const logSet = (ei, si, currentSet) => {
    const exercise = session?.exercises?.[ei];
    if (!exercise) {
      return;
    }
    const nextDone = !currentSet.done;
    const setKey = `${ei}-${si}`;
    setSetFeedback((old) => ({ ...old, [setKey]: (old[setKey] || 0) + 1 }));
    const historicalBest = histBest(exercise.name);
    const otherPRMax = Math.max(0, ...exercise.sets.filter((x, k) => k !== si && x.pr).map((x) => +x.w || 0));
    const isNewPR = nextDone && historicalBest > 0 && (+currentSet.w || 0) > Math.max(historicalBest, otherPRMax);
    if (isNewPR) {
      setPrBurst({ id: Date.now(), exercise: exercise.name, weight: +currentSet.w || 0 });
      playPRSound();
    }
    if (nextDone && exercise.sets.every((st, index) => index === si || st.done)) {
      const hasPR = isNewPR || exercise.sets.some((st) => st.pr);
      setExerciseFeedback((old) => ({ ...old, [ei]: { count: (old[ei]?.count || 0) + 1, pr: hasPR } }));
    }
    upd(ei, si, { done: nextDone });
  };

  const setEx = (ei, patch) => setSession((s) => ({ ...s, exercises: s.exercises.map((e, i) => (i === ei ? { ...e, ...patch } : e)) }));

  const removeEx = (ei) => {
    const exercise = session?.exercises?.[ei];
    if (!exercise || !window.confirm(`Delete ${exercise.name} from this workout?`)) {
      return;
    }
    setSession((s) => (s ? { ...s, exercises: s.exercises.filter((_, i) => i !== ei) } : s));
    setExerciseFeedback((old) => {
      const next = {};
      Object.entries(old).forEach(([k, v]) => {
        const index = +k;
        if (index < ei) {
          next[index] = v;
        } else if (index > ei) {
          next[index - 1] = v;
        }
      });
      return next;
    });
  };

  const addSet = (ei) => setSession((s) => ({
    ...s,
    exercises: s.exercises.map((e, i) => {
      if (i !== ei) {
        return e;
      }
      const l = e.sets[e.sets.length - 1] || { w: 20, r: 8 };
      return { ...e, sets: [...e.sets, { w: l.w, r: l.r, done: false, pr: false }] };
    }),
  }));

  const delSet = (ei) => setSession((s) => ({
    ...s,
    exercises: s.exercises.map((e, i) => (i === ei ? { ...e, sets: e.sets.slice(0, -1) } : e)),
  }));

  const addEx = (name, bw = BW_LIFTS.includes(name)) => {
    if (!name) {
      return;
    }
    setSession((s) => ({
      ...s,
      exercises: [...s.exercises, { name, bw, skipped: false, sets: [{ w: 20, r: 8, done: false, pr: false }] }],
    }));
    setExercisePicker(false);
  };

  const totalSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.length, 0) || 0;
  const doneSets = session?.exercises.filter((e) => !e.skipped).reduce((a, e) => a + e.sets.filter((s) => s.done).length, 0) || 0;

  const playCompletionSound = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        return;
      }
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + i * 0.07);
        gain.gain.setValueAtTime(0.0001, now + i * 0.07);
        gain.gain.exponentialRampToValueAtTime(0.13, now + i * 0.07 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.07 + 0.38);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.07);
        osc.stop(now + i * 0.07 + 0.4);
      });
      setTimeout(() => ctx.close().catch(() => {}), 1000);
    } catch (e) {
      console.warn("Completion sound unavailable", e);
    }
  };

  const finish = async ({ intensity, note, saveTpl }) => {
    const exercises = session.exercises
      .filter((e) => !e.skipped && e.sets.some((s) => s.done))
      .map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) }));
    const prs = exercises.filter((e) => e.sets.some((s) => s.pr)).length;
    const volume = exercises.reduce((a, e) => a + e.sets.reduce((b, s) => b + (+s.w || 0) * (+s.r || 0), 0), 0);
    const endedAt = editingId ? (session.endedAt || null) : (session.endedAt || Date.now());
    const startedAt = session.startedAt || (editingId ? null : endedAt);
    const pausedMs = (session.pausedSeconds || 0) * 1000 + (session.pausedAt ? Math.max(0, endedAt - session.pausedAt) : 0);
    const durationSeconds = editingId ? Math.max(0, +(session.durationSeconds || ((session.duration || 0) * 60))) : Math.max(0, Math.floor((endedAt - startedAt - pausedMs) / 1000));
    const duration = Math.round(durationSeconds / 60);
    const clientSaveId = `${uid}_${session.date}_${startedAt || Date.now()}`;
    const workoutData = {
      uid, date: session.date, title: session.title, split: session.split, intensity, note,
      duration, durationSeconds, startedAt, endedAt, startClock: clockTime(startedAt), endClock: clockTime(endedAt),
      exercises, prs, volume, clientSaveId,
    };
    const completedSummary = {
      title: session.title,
      exercises: exercises.map((e) => ({ name: e.name, sets: e.sets.map((st) => ({ reps: +st.r || 0, weight: +st.w || 0 })) })),
    };
    if (!editingId && workouts.some((w) => w.uid === uid && w.date === session.date)) {
      return false;
    }

    const key = `${uid}:${editingId ? `edit:${editingId}:${Date.now()}` : `workout:${session.date}`}`;
    const templateExercises = saveTpl && session.tplId
      ? session.exercises.filter((e) => !e.skipped).map((e) => ({ name: e.name, bw: e.bw, sets: e.sets.length, reps: +e.sets[0]?.r || 8, weight: +e.sets[0]?.w || 0 }))
      : null;
    const outboxItem = { uid, key, workoutData, editingId: editingId || null, templateId: templateExercises ? session.tplId : null, templateExercises };

    await localPut("outbox", key, outboxItem);
    await localDelete("drafts", uid);
    setCelebration({ ...completedSummary, uid, leaderboardRows, syncState: "pending", syncKey: key });
    setSession(null);
    setWrap(false);
    setEditingId(null);
    onPauseChange?.(false);
    onEditComplete?.();

    syncWorkoutOutboxItem(outboxItem).then(() => {
      setCelebration((current) => (current?.syncKey === key ? { ...current, syncState: "synced" } : current));
    }).catch((err) => {
      console.error("Workout saved locally; Firebase sync is pending", err);
      setCelebration((current) => (current?.syncKey === key ? { ...current, syncState: "pending", syncError: err?.message || "Waiting for connection" } : current));
    });
    return true;
  };

  if (!session) {
    return (
      <div className="space-y-6 max-w-2xl mx-auto view-enter">
        <div className="flex items-end justify-between">
          <div>
            <p className="app-kicker">{new Date(date + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</p>
            <h1 className="app-title text-2xl font-black mt-1">Ready to train?</h1>
          </div>
          <button className="tactile text-xs app-muted hover:text-emerald-300 underline" onClick={() => setDate(today())}>Today</button>
        </div>
        <button
          onClick={() => start(null)}
          className="tactile app-primary w-full p-5 text-left flex items-center justify-between"
        >
          <span>
            <b className="block text-lg font-extrabold tracking-tight">Start workout</b>
            <span className="text-sm text-emerald-200/70">Start with a blank freestyle session</span>
          </span>
          <span className="w-11 h-11 rounded-full bg-emerald-400/15 grid place-items-center"><Play size={20} fill="currentColor" /></span>
        </button>
        <div className="flex items-center gap-3">
          <span className="text-xs app-muted font-semibold uppercase tracking-wider">Workout date</span>
          <Input type="date" className="max-w-[175px]" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <div className="flex items-end justify-between mb-3">
            <div>
              <p className="app-kicker">Quick start</p>
              <h2 className="text-lg font-extrabold mt-0.5">Your routines</h2>
            </div>
            <span className="app-muted text-xs tabular-nums">{templates.length}</span>
          </div>
          {templates.length === 0 ? (
            <Card><p className="text-sm app-muted">No routines yet. Add a starter pack in Templates to get one-tap workouts.</p></Card>
          ) : (
            <div className="grid sm:grid-cols-2 gap-3">
              {templates.map((t) => (
                <Card key={t.id} className="flex flex-col">
                  <div className="flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color] || "bg-emerald-400"}`} />
                    <span className="text-[10px] app-muted uppercase tracking-wider font-bold">{t.split}</span>
                  </div>
                  <b className="text-lg mt-2 tracking-tight">{t.name}</b>
                  <p className="app-muted text-xs mt-1 mb-4 tabular-nums">
                    {t.exercises.length} exercises · {t.exercises.reduce((n, e) => n + (+e.sets || 0), 0)} sets
                  </p>
                  <Primary className="w-full mt-auto flex items-center justify-center gap-2" onClick={() => start(t)}>
                    <Play size={15} fill="currentColor" /> Start workout
                  </Primary>
                </Card>
              ))}
            </div>
          )}
        </div>
        {celebration && <WorkoutCelebration summary={celebration} leaderboardRows={leaderboardRows} onClose={() => setCelebration(null)} />}
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-2xl mx-auto view-enter">
      <PRConfetti burst={prBurst} />
      <div className="sticky top-16 z-30 bg-[#090a0a]/92 backdrop-blur-xl border-b border-white/[0.07] pb-3.5 pt-2.5 space-y-3 -mx-3 px-3 sm:mx-0 sm:px-0">
        {editingId && (
          <div className="inline-flex items-center gap-2 text-xs font-bold text-amber-300 bg-amber-400/10 border border-amber-400/25 rounded-lg px-2.5 py-1">
            Editing previous workout · {session.date}
          </div>
        )}
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              {!editingId && <span className={`live-dot ${session.pausedAt ? "live-dot-paused" : ""}`} />}
              <p className="app-kicker">{editingId ? "Editing session" : session.pausedAt ? "Workout paused" : "Live workout"}</p>
            </div>
            <Input className="w-full font-extrabold mt-1.5" value={session.title} onChange={(e) => setSession({ ...session, title: e.target.value })} />
          </div>
          <div className="text-right shrink-0">
            <span className="block font-mono text-xl font-black tracking-tight text-emerald-300 tabular-nums">{mmss(elapsed)}</span>
            <span className="block text-[10px] app-muted tabular-nums">
              Started {clockTime(session.startedAt)} · {session.pausedAt ? "Paused" : `Now ${clockTime(clockNow)}`}
            </span>
            {!editingId && (
              <button
                onClick={session.pausedAt ? resumeWorkout : pauseWorkout}
                className={`tactile mt-1.5 rounded-lg px-3 py-1.5 text-xs font-bold border ${session.pausedAt ? "bg-emerald-400 text-[#07140b] border-emerald-300" : "bg-[#171a19] text-amber-200 border-white/10"}`}
              >
                {session.pausedAt ? "▶ Resume" : "Ⅱ Pause"}
              </button>
            )}
          </div>
        </div>
        {session.pausedAt && (
          <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-3.5 py-2.5 text-xs text-amber-100 flex items-center justify-between gap-2 view-enter">
            <span>Workout paused · Your progress is safe while you browse.</span>
            <button onClick={resumeWorkout} className="tactile font-bold underline shrink-0">Resume workout</button>
          </div>
        )}
        <div className="flex items-center gap-3 text-xs app-muted">
          <span className="font-bold tabular-nums text-zinc-300">{doneSets}/{totalSets} sets</span>
          <div className="flex-1 h-2 bg-zinc-800/90 rounded-full overflow-hidden">
            <div className="progress-fill h-full bg-emerald-400 rounded-full" style={{ width: `${totalSets ? (doneSets / totalSets) * 100 : 0}%` }} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Timer size={14} className={rest.left > 0 ? "text-amber-300" : "text-zinc-400"} />
          {[60, 90, 120].map((p) => (
            <button
              key={p}
              onClick={() => setRest({ preset: p, left: 0 })}
              className={`tactile px-2.5 py-1 rounded-lg font-bold ${rest.preset === p ? "bg-amber-400 text-zinc-950" : "bg-[#171a19] text-zinc-400 border border-white/[0.06]"}`}
            >
              {p}s
            </button>
          ))}
          <span className={`font-mono font-bold ml-auto px-2.5 py-1 rounded-lg tabular-nums ${rest.left > 0 ? "bg-amber-400/15 text-amber-300 border border-amber-400/30" : "text-zinc-400"}`}>
            {rest.left > 0 ? `Rest ${mmss(rest.left)}` : "Ready"}
          </span>
          <button className="tactile app-muted hover:text-zinc-200 underline" onClick={() => setRest({ ...rest, left: 0 })}>reset</button>
        </div>
      </div>

      {session.exercises.map((e, ei) => {
        const prevWorkout = [...history]
          .filter((w) => w.date < session.date)
          .sort((a, b) => b.date.localeCompare(a.date))
          .find((w) => (w.exercises || []).some((x) => x.name === e.name));
        const prevEx = prevWorkout?.exercises?.find((x) => x.name === e.name);
        const prevSets = prevEx?.sets || [];
        const exerciseComplete = !e.skipped && e.sets.length > 0 && e.sets.every((st) => st.done);
        const exerciseHasPR = exerciseComplete && e.sets.some((st) => st.pr);
        return (
          <div
            key={`${ei}-${exerciseFeedback[ei]?.count || 0}`}
            className={`app-exercise ${e.skipped ? "opacity-45" : ""} ${exerciseComplete ? `exercise-complete ${exerciseHasPR ? "exercise-complete-pr" : ""}` : ""} ${exerciseFeedback[ei]?.count ? `exercise-feedback ${exerciseFeedback[ei].pr ? "exercise-complete-pr" : ""}` : ""}`}
          >
            <div className="p-4 pb-3">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <b className="flex-1 min-w-[8rem] text-base tracking-tight">{e.name}</b>
                <button
                  onClick={() => setEx(ei, { bw: !e.bw })}
                  className={`tactile text-xs font-semibold px-2.5 py-1.5 rounded-lg border ${e.bw ? "bg-emerald-400/15 text-emerald-300 border-emerald-400/30" : "bg-[#171a19] text-zinc-400 border-white/[0.06]"}`}
                >
                  {e.bw ? "Bodyweight ✓" : "BW?"}
                </button>
                <button
                  onClick={() => setEx(ei, { skipped: !e.skipped })}
                  className="tactile text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-[#171a19] text-zinc-300 border border-white/[0.06]"
                >
                  {e.skipped ? "Unskip" : "Skip"}
                </button>
                <button
                  onClick={() => removeEx(ei)}
                  aria-label={`Delete ${e.name} from workout`}
                  title="Delete exercise"
                  className="tactile p-2 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 border border-rose-500/15"
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <p className="text-xs text-amber-300/95 mt-2 tabular-nums">
                Best: {histBest(e.name) > 0 ? `${fmt(histBest(e.name))} kg` : "No PR yet"}
                <span className="text-white/20"> · </span>
                <span className="app-muted">Previous: {prevSets.length ? prevSets.map((x) => `${x.w}×${x.r}`).join(" / ") : "—"}</span>
              </p>
            </div>
            {!e.skipped && (
              <div className="px-3 pb-3.5">
                <div className="app-set-head">
                  <span>Set</span>
                  <span>kg</span>
                  <span>Reps</span>
                  <span className="text-right">Done</span>
                </div>
                <div className="space-y-1">
                  {e.sets.map((s, si) => (
                    <div
                      key={`${si}-${setFeedback[`${ei}-${si}`] || 0}`}
                      className={`app-set-row ${s.done ? "app-set-row-done" : ""} ${setFeedback[`${ei}-${si}`] ? "set-row-feedback" : ""}`}
                    >
                      <span className="app-set-number">{si + 1}</span>
                      <div className="app-stepper app-weight-control">
                        <button
                          aria-label="Decrease weight by 0.5 kg"
                          onClick={() => upd(ei, si, { w: Math.max(0, Math.round(((+s.w || 0) - 0.5) * 10) / 10) })}
                        >
                          <Minus size={11} />
                        </button>
                        <input
                          aria-label={`Set ${si + 1} weight`}
                          type="number"
                          inputMode="decimal"
                          step="0.5"
                          value={s.w}
                          onChange={(ev) => upd(ei, si, { w: +ev.target.value })}
                        />
                        <button
                          aria-label="Increase weight by 0.5 kg"
                          onClick={() => upd(ei, si, { w: Math.round(((+s.w || 0) + 0.5) * 10) / 10 })}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                      <div className="app-stepper">
                        <input
                          aria-label={`Set ${si + 1} reps`}
                          type="number"
                          inputMode="numeric"
                          value={s.r}
                          onChange={(ev) => upd(ei, si, { r: +ev.target.value })}
                        />
                      </div>
                      <button
                        onClick={() => logSet(ei, si, s)}
                        className={`tactile h-9 rounded-xl flex items-center justify-center gap-1 text-xs font-bold ${s.done ? "app-done set-log-success" : "bg-[#132519] text-emerald-300 border border-emerald-400/35"}`}
                      >
                        <Check size={14} strokeWidth={2.75} />
                        {s.done ? "Done" : "Log"}
                      </button>
                      {s.pr && <span className="pr-badge-enter col-span-4 text-[10px] text-amber-300 font-extrabold tracking-wider pl-1 pt-0.5">★ NEW PERSONAL RECORD</span>}
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 mt-3">
                  <Ghost onClick={() => addSet(ei)} className="!py-1.5 !px-3 text-xs">+ Add set</Ghost>
                  <Ghost onClick={() => delSet(ei)} className="!py-1.5 !px-3 text-xs">− Remove set</Ghost>
                </div>
              </div>
            )}
          </div>
        );
      })}

      <button
        onClick={() => setExercisePicker(true)}
        className="tactile w-full rounded-2xl border border-dashed border-emerald-400/30 bg-emerald-400/[0.03] hover:bg-emerald-400/[0.07] p-4 flex items-center justify-center gap-2 text-sm font-bold text-emerald-300"
      >
        <Plus size={17} /> Add exercise
      </button>

      <div className="sticky bottom-3 flex gap-2 rounded-2xl border border-white/10 bg-[#101211]/95 backdrop-blur-xl p-2 shadow-2xl">
        <Ghost
          className="flex-1"
          onClick={() => {
            localDelete("drafts", uid);
            setSession(null);
            setEditingId(null);
            onPauseChange?.(false);
            onEditComplete?.();
          }}
        >
          Discard
        </Ghost>
        <Primary
          className="flex-[2]"
          onClick={() => {
            const endedAt = Date.now();
            setClockNow(endedAt);
            setSession((s) => ({ ...s, endedAt }));
            setWrap(true);
          }}
        >
          Finish workout
        </Primary>
      </div>

      {exercisePicker && (
        <ExercisePicker
          uid={uid}
          customExercises={customExercises}
          onClose={() => setExercisePicker(false)}
          onAdd={(name, bw) => {
            addEx(name, bw);
            setExercisePicker(false);
          }}
        />
      )}
      {wrap && (
        <Wrap
          secs={elapsed}
          startedAt={session.startedAt}
          pausedAt={session.pausedAt}
          pausedSeconds={session.pausedSeconds || 0}
          editing={!!editingId}
          savedEndedAt={session.endedAt}
          canSave={!!session.tplId}
          onClose={() => {
            if (!editingId) {
              setSession((s) => ({ ...s, endedAt: null }));
            }
            setWrap(false);
          }}
          onLogStart={playCompletionSound}
          onSave={finish}
        />
      )}
      {celebration && <WorkoutCelebration summary={celebration} leaderboardRows={leaderboardRows} onClose={() => setCelebration(null)} />}
    </div>
  );
}

function WorkoutCelebration({ summary, leaderboardRows = [], onClose }) {
  const particles = Array.from({ length: 44 }, (_, i) => {
    const angle = (Math.PI * 2 * i) / 44;
    const distance = 128 + (i % 5) * 28;
    return { i, sx: `${Math.cos(angle) * distance}px`, sy: `${Math.sin(angle) * distance}px`, delay: `${(i % 11) * 20}ms` };
  });
  const confettiColors = ["#eaffef", "#86efac", "#facc15", "#ffffff", "#34d399"];
  const confetti = Array.from({ length: 52 }, (_, i) => ({
    i,
    left: `${(i * 19) % 100}%`,
    dx: `${((i % 7) - 3) * 28}px`,
    rot: `${(i % 2 === 0 ? 1 : -1) * (360 + (i % 4) * 180)}deg`,
    dur: `${2.1 + (i % 5) * 0.35}s`,
    delay: `${(i % 10) * 90}ms`,
    w: i % 3 === 0 ? 9 : 6,
    h: i % 2 === 0 ? 5 : 10,
    color: confettiColors[i % confettiColors.length],
  }));
  const board = [...leaderboardRows].sort((a, b) => b.consistency - a.consistency);
  const myRow = board.find((r) => r.uid === summary.uid);
  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-[#06823e] text-[#061b0e] workout-success-screen">
      {confetti.map((c) => (
        <span
          key={c.i}
          className="finish-confetti"
          style={{
            left: c.left,
            width: `${c.w}px`,
            height: `${c.h}px`,
            background: c.color,
            "--dx": c.dx,
            "--rot": c.rot,
            "--dur": c.dur,
            "--delay": c.delay,
          }}
        />
      ))}
      <div className="min-h-full w-full flex flex-col items-center justify-start px-4 py-8 sm:py-12">
        <div className="relative mx-auto w-56 h-48 flex items-center justify-center shrink-0">
          {particles.map((p) => (
            <span key={p.i} className="workout-success-particle" style={{ "--sx": p.sx, "--sy": p.sy, animationDelay: p.delay }} />
          ))}
          <span className="workout-success-ring" />
          <span className="workout-success-ring-2" />
          <div className="relative z-10 w-28 h-28 rounded-full bg-[#eaffef] shadow-[0_0_0_14px_rgba(234,255,239,0.16),0_0_90px_rgba(234,255,239,0.72)] flex items-center justify-center workout-success-tick">
            <svg viewBox="0 0 64 64" className="w-16 h-16" fill="none">
              <path d="M12 33L26 47L53 17" stroke="#06823e" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" className="workout-success-check" />
            </svg>
          </div>
        </div>
        <div className="text-center workout-success-heading">
          <p className="text-xs font-black tracking-[0.28em] uppercase text-white/80">
            {summary.syncState === "synced" ? "Session synced successfully" : "Saved on this device · Syncing to cloud"}
          </p>
          <h2 className="text-4xl sm:text-6xl font-black tracking-[-0.055em] text-white mt-2">WORKOUT COMPLETE</h2>
          <p className="text-sm text-white/80 mt-2 font-medium">You showed up. You put in the work.</p>
        </div>
        <div className="w-full max-w-xl mt-8 rounded-3xl bg-[#09120c] text-white border border-white/15 shadow-2xl p-4 sm:p-6 workout-success-details">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3 mb-3">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-emerald-300 font-black">Workout name</p>
              <h3 className="text-xl font-black mt-1 tracking-tight">{summary.title}</h3>
            </div>
            <span className="rounded-full bg-emerald-400/15 border border-emerald-400/30 text-emerald-200 px-3 py-1 text-xs font-bold">
              {summary.syncState === "synced" ? "✓ Synced" : "◌ Syncing"}
            </span>
          </div>
          <p className="text-[10px] uppercase tracking-[0.22em] text-emerald-300 font-black mb-3">Exercises completed</p>
          <div className="space-y-2">
            {summary.exercises.map((e, i) => {
              const reps = [...new Set(e.sets.map((st) => st.reps))].join(", ");
              return (
                <div
                  key={`${e.name}-${i}`}
                  className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 items-center rounded-xl bg-white/[0.05] border border-white/[0.05] px-3.5 py-3 text-xs sm:text-sm workout-success-exercise"
                  style={{ animationDelay: `${1.3 + i * 0.09}s`, "--strike-delay": `${1.55 + i * 0.09}s` }}
                >
                  <span className="font-bold text-white/70 truncate"><span className="strike-line">{e.name}</span></span>
                  <span className="text-emerald-100 whitespace-nowrap tabular-nums">reps: {reps || 0}</span>
                  <span className="text-emerald-300 font-bold whitespace-nowrap tabular-nums">sets: {e.sets.length}</span>
                </div>
              );
            })}
            {!summary.exercises.length && <p className="text-sm text-white/60">No completed sets were logged.</p>}
          </div>
        </div>
        <div className="w-full max-w-3xl mt-5 rounded-3xl bg-[#09120c] text-white border border-white/15 shadow-2xl p-4 sm:p-6 workout-success-board">
          <div className="flex items-end justify-between gap-3 mb-4">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-emerald-300 font-black">Live leaderboard</p>
              <h3 className="text-xl sm:text-2xl font-black mt-1 tracking-tight">Your points, your climb.</h3>
            </div>
            <div className="text-right">
              <div className="text-2xl font-black text-emerald-300 tabular-nums">{fmt(myRow?.consistency || 0)}</div>
              <p className="text-[10px] text-white/55">your current points</p>
            </div>
          </div>
          {board.length ? (
            <div className="h-64 sm:h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={board} margin={{ top: 12, right: 8, left: -18, bottom: 8 }}>
                  <XAxis dataKey="profile.name" tick={{ fill: "#c4d9ca", fontSize: 10 }} interval={0} angle={-18} textAnchor="end" height={48} />
                  <YAxis tick={{ fill: "#9bb4a2", fontSize: 10 }} />
                  <Tooltip contentStyle={{ background: "#101612", border: "1px solid #28613a", borderRadius: 12, color: "#fff" }} formatter={(v) => [`${fmt(v)} pts`, "Consistency"]} labelFormatter={(label) => label} />
                  <Bar dataKey="consistency" radius={[7, 7, 0, 0]} animationDuration={1500} animationEasing="ease-out">
                    {board.map((r) => (
                      <Cell key={r.uid} fill={r.uid === summary.uid ? "#86efac" : "#22683e"} stroke={r.uid === summary.uid ? "#eaffef" : "none"} strokeWidth={2} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-sm text-white/55">Leaderboard scores will appear here once profiles are available.</p>
          )}
          <p className="text-[11px] text-white/45 mt-2">The chart refreshes automatically as the leaderboard receives your saved workout.</p>
        </div>
        <button
          className="tactile mt-7 rounded-xl bg-[#eaffef] text-[#06572a] font-black tracking-wide px-8 py-3.5 shadow-xl workout-success-button"
          onClick={onClose}
        >
          BACK TO DASHBOARD
        </button>
      </div>
    </div>
  );
}

function Wrap({ secs, startedAt, pausedAt, pausedSeconds = 0, editing, savedEndedAt, canSave, onClose, onLogStart, onSave }) {
  const [intensity, setI] = useState("Moderate");
  const [note, setNote] = useState("");
  const [saveTpl, setSaveTpl] = useState(true);
  const [logging, setLogging] = useState(false);
  const [saveError, setSaveError] = useState("");
  const handleLog = async () => {
    if (logging) {
      return;
    }
    setLogging(true);
    setSaveError("");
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
        <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e0d] p-4 space-y-2.5">
          <div className="flex justify-between text-sm"><span className="app-muted">Started</span><b className="text-emerald-300 tabular-nums">{clockTime(startedAt)}</b></div>
          <div className="flex justify-between text-sm"><span className="app-muted">Ended</span><b className="text-emerald-300 tabular-nums">{editing ? clockTime(savedEndedAt) : clockTime(endedAt)}</b></div>
          <div className="flex justify-between text-sm border-t border-white/[0.07] pt-2.5"><span className="app-muted">Workout duration</span><b className="font-mono text-emerald-300 tabular-nums">{mmss(durationSeconds)}</b></div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {INTENSITY.map((i) => (
            <button
              key={i}
              onClick={() => setI(i)}
              className={`tactile py-2.5 rounded-xl text-xs ${intensity === i ? "bg-[#132519] text-emerald-300 border border-emerald-400/45 font-bold" : "bg-[#171a19] text-zinc-400 border border-white/[0.06]"}`}
            >
              {i}
            </button>
          ))}
        </div>
        <Input className="w-full" placeholder="Note for the feed (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        {canSave && (
          <label className="flex items-center gap-2.5 text-sm text-zinc-300 cursor-pointer">
            <input type="checkbox" checked={saveTpl} onChange={(e) => setSaveTpl(e.target.checked)} className="accent-emerald-400 w-4 h-4" />
            Save changes back to template
          </label>
        )}
        {saveError && <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{saveError}</p>}
        <Primary disabled={logging} className={`w-full py-3 ${logging ? "workout-log-button-active" : "workout-log-button"}`} onClick={handleLog}>
          {logging ? "Saving workout…" : "Log workout"}
        </Primary>
      </div>
    </Modal>
  );
}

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
  const mine = workouts.filter((w) => w.uid === me.uid);
  const ranked = [...rows].sort((a, b) => b.consistency - a.consistency);
  const rank = Math.max(1, ranked.findIndex((r) => r.uid === me.uid) + 1);
  const isLeader = rank === 1 && (me.consistency || 0) > 0;
  const displayDate = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const startFreestyle = () => { setChooseStart(false); onDeploy(null, startDate); };
  const startTemplate = (t) => { setChooseStart(false); onDeploy(t, startDate); };
  return (
    <div className="max-w-xl mx-auto space-y-6 pt-2 view-enter">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wider app-muted">{displayDate}</p>
        <p className="text-xl sm:text-2xl font-black tracking-tight text-emerald-300">“{quote}”</p>
      </header>

      <section className="app-card p-5">
        <div className="flex items-center gap-4">
          <Avatar p={profile} size="w-14 h-14" text="text-2xl" />
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-black truncate tracking-tight">{profile.name}</h1>
            <button className="tactile text-sm text-emerald-300/90 hover:text-emerald-200 font-semibold mt-0.5" onClick={() => onProfile(me.uid)}>
              {isLeader ? (crown.title || "Leaderboard Champion") : `#${rank} on the leaderboard`}
              {isLeader && <span className="ml-2 text-amber-300">♛</span>}
            </button>
          </div>
          <div className="text-right">
            <p className="app-muted text-[10px] uppercase tracking-wider font-bold">Sessions</p>
            <div className="flex items-center justify-end gap-1.5 mt-1">
              {me.streak > 0 && <Flame size={19} className="text-amber-400 fill-amber-400" />}
              <span className="text-3xl font-black tabular-nums leading-none">{me.total || mine.length}</span>
              {me.streak > 0 && <span className="text-sm font-bold text-amber-300 tabular-nums">{me.streak}🔥</span>}
            </div>
            {me.streak > 0 && <p className="text-[10px] text-amber-300/80 mt-0.5">day streak</p>}
          </div>
        </div>
      </section>

      <section className="space-y-2.5">
        <div className="flex gap-2.5">
          <Primary className="flex-1 min-h-14 text-base font-extrabold inline-flex items-center justify-center gap-2" onClick={() => setChooseStart(true)}>
            <Play size={18} fill="currentColor" /> Start workout
          </Primary>
          <label className="app-card px-3.5 min-w-[138px] flex flex-col justify-center gap-1 cursor-pointer">
            <span className="text-[10px] app-muted uppercase tracking-wider font-bold">Date</span>
            <input aria-label="Workout date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="bg-transparent text-sm font-bold text-zinc-100 w-full outline-none tabular-nums" />
          </label>
        </div>
        <p className="text-[11px] app-muted">Workouts log for today by default. Pick another date to backdate.</p>
      </section>

      {chooseStart && (
        <Modal title="Start your workout" onClose={() => setChooseStart(false)}>
          <div className="space-y-4">
            <p className="text-sm app-muted">
              Choose how you want to train on {new Date(startDate + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}.
            </p>
            <button onClick={startFreestyle} className="tactile w-full rounded-2xl border border-emerald-400/35 bg-emerald-400/[0.08] p-4 text-left">
              <b className="block text-emerald-200">Freestyle workout</b>
              <span className="text-xs app-muted">Build your session exercise by exercise.</span>
            </button>
            <div className="space-y-2">
              <p className="text-[10px] app-muted uppercase tracking-wider font-extrabold">Deploy a previous template</p>
              {templates.length ? templates.map((t) => (
                <button
                  key={t.id}
                  onClick={() => startTemplate(t)}
                  className="tactile w-full rounded-xl border border-white/[0.08] bg-[#161918] hover:border-emerald-400/35 p-3.5 text-left flex items-center justify-between"
                >
                  <span>
                    <b className="block text-sm text-zinc-100">{t.name}</b>
                    <span className="text-xs app-muted">{t.split} · {t.exercises?.length || 0} exercises</span>
                  </span>
                  <Play size={16} className="text-emerald-300" fill="currentColor" />
                </button>
              )) : <p className="text-sm app-muted">No templates yet. Choose freestyle to get started.</p>}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TemplatesTab({ uid, templates, customExercises = [], onDeploy }) {
  const [edit, setEdit] = useState(null);
  const addPack = async (k) => {
    for (const t of PACKS[k]) {
      await addDoc(priv(uid), t);
    }
  };
  const blank = { name: "New Template", split: "Push", color: "emerald", exercises: [ex("Bench Press")] };
  return (
    <div className="space-y-5 max-w-2xl mx-auto view-enter">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="app-kicker">Routines</p>
          <h1 className="app-title text-2xl font-black mt-0.5">Templates</h1>
        </div>
        <Primary onClick={() => setEdit(blank)} className="inline-flex items-center gap-1.5"><Plus size={16} /> New template</Primary>
      </div>
      <Card>
        <p className="text-xs font-extrabold uppercase tracking-wider app-muted mb-3">Starter packs</p>
        <div className="flex flex-wrap gap-2">
          {Object.keys(PACKS).map((k) => (
            <Ghost key={k} onClick={() => addPack(k)} className="!py-2 !px-3 text-xs">{k} ({PACKS[k].length})</Ghost>
          ))}
        </div>
      </Card>
      <div className="grid sm:grid-cols-2 gap-3.5">
        {templates.map((t) => (
          <Card key={t.id} className="flex flex-col">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full ${TAGCLS[t.color] || "bg-emerald-400"}`} />
              <b className="truncate">{t.name}</b>
              <span className="text-[10px] font-bold uppercase tracking-wider app-muted">{t.split}</span>
              <div className="ml-auto flex gap-0.5">
                <button className="tactile p-2 rounded-lg hover:bg-white/[0.06] text-zinc-400 hover:text-zinc-100" onClick={() => setEdit(t)}><Pencil size={15} /></button>
                <button className="tactile p-2 rounded-lg hover:bg-white/[0.06] text-zinc-400 hover:text-zinc-100" onClick={() => { const { id, ...r } = t; addDoc(priv(uid), { ...r, name: r.name + " (copy)" }); }}><Copy size={15} /></button>
                <button className="tactile p-2 rounded-lg hover:bg-rose-500/10 text-rose-400" onClick={() => deleteDoc(doc(priv(uid), t.id))}><Trash2 size={15} /></button>
              </div>
            </div>
            <p className="text-xs app-muted my-3 leading-relaxed">
              {t.exercises.map((e) => `${e.name} ${e.sets}×${e.reps}`).join(" · ")}
            </p>
            <Primary className="w-full mt-auto flex items-center justify-center gap-2" onClick={() => onDeploy(t)}>
              <Play size={14} fill="currentColor" /> Deploy now
            </Primary>
          </Card>
        ))}
      </div>
      {edit && (
        <TemplateEditor
          uid={uid}
          customExercises={customExercises}
          t={edit}
          onClose={() => setEdit(null)}
          onSave={async (t) => {
            const { id, ...r } = t;
            if (id) {
              await setDoc(doc(priv(uid), id), r);
            } else {
              await addDoc(priv(uid), r);
            }
            setEdit(null);
          }}
        />
      )}
    </div>
  );
}

function TemplateEditor({ uid, customExercises = [], t, onSave, onClose }) {
  const [d, setD] = useState(t);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingExerciseIndex, setEditingExerciseIndex] = useState(null);
  const setE = (i, p) => setD((old) => ({ ...old, exercises: old.exercises.map((e, j) => (j === i ? { ...e, ...p } : e)) }));
  const addExercise = (name, bw = BW_LIFTS.includes(name)) => {
    if (!name) {
      return;
    }
    setD((old) => ({ ...old, exercises: [...old.exercises, ex(name, 3, 8, bw ? 0 : 20)] }));
    setPickerOpen(false);
  };

  return (
    <Modal title="Template" onClose={onClose}>
      <div className="space-y-3.5">
        <Input className="w-full" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Template name" />
        <select className="w-full app-input px-3.5 py-2.5 text-sm outline-none" value={d.split} onChange={(e) => setD({ ...d, split: e.target.value })}>
          {SPLITS.map((s) => <option key={s} className="bg-zinc-900">{s}</option>)}
        </select>
        <div className="flex gap-2.5">
          {TAGS.map((c) => (
            <button
              key={c}
              onClick={() => setD({ ...d, color: c })}
              className={`tactile w-7 h-7 rounded-full ${TAGCLS[c]} ${d.color === c ? "ring-2 ring-white scale-110" : "opacity-75 hover:opacity-100"}`}
            />
          ))}
        </div>
        {d.exercises.map((e, i) => (
          <div key={i} className="bg-[#161918] border border-white/[0.06] rounded-2xl p-3.5 space-y-2.5">
            <div className="flex gap-2 items-center">
              <div className="flex-1 min-w-0">
                {editingExerciseIndex === i ? (
                  <Input
                    autoFocus
                    className="w-full"
                    value={e.name}
                    aria-label={`Edit exercise ${i + 1} name`}
                    onChange={(ev) => setE(i, { name: ev.target.value })}
                    onKeyDown={(ev) => { if (ev.key === "Enter") setEditingExerciseIndex(null); }}
                  />
                ) : (
                  <b className="text-sm text-zinc-100">{e.name}</b>
                )}
              </div>
              <button
                type="button"
                title="Edit exercise name"
                aria-label={`Edit ${e.name}`}
                className="tactile p-2 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-zinc-100"
                onClick={() => setEditingExerciseIndex(editingExerciseIndex === i ? null : i)}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                title="Delete exercise"
                aria-label={`Delete ${e.name} from template`}
                className="tactile p-2 rounded-lg hover:bg-rose-500/10 text-rose-400"
                onClick={() => {
                  if (window.confirm(`Remove ${e.name} from this template?`)) {
                    setD((old) => ({ ...old, exercises: old.exercises.filter((_, j) => j !== i) }));
                    setEditingExerciseIndex(null);
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[11px] app-muted">
              {[["Sets", "sets"], ["Reps", "reps"], ["Weight (kg)", "weight"]].map(([l, k]) => (
                <label key={k} className="font-semibold">
                  {l}
                  <Input type="number" inputMode="decimal" className="w-full mt-1" value={e[k]} onChange={(ev) => setE(i, { [k]: +ev.target.value })} />
                </label>
              ))}
            </div>
          </div>
        ))}
        <button
          className="tactile w-full rounded-xl border border-dashed border-emerald-400/30 bg-emerald-400/[0.04] hover:bg-emerald-400/[0.08] p-3 flex items-center justify-center gap-2 text-sm font-bold text-emerald-300"
          onClick={() => setPickerOpen(true)}
        >
          <Plus size={16} /> Add exercise
        </button>
        <Primary className="w-full py-3" onClick={() => onSave(d)}>Save template</Primary>
      </div>
      {pickerOpen && (
        <ExercisePicker
          embedded
          uid={uid}
          customExercises={customExercises}
          onClose={() => setPickerOpen(false)}
          onAdd={(name, bw) => {
            addExercise(name, bw);
            setPickerOpen(false);
          }}
        />
      )}
    </Modal>
  );
}

function CalendarTab({ uid, workouts, restDays = [], profiles, templates, goal, onDeploy, onProfile, onEdit, onDelete, onImport, onLogRestDay, onDeleteRestDay }) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [m, setM] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const [scope, setScope] = useState("me");
  const [sel, setSel] = useState(today());
  const ym = iso(m).slice(0, 7);
  const inMonth = workouts.filter((w) => w.date.startsWith(ym));
  const mine = inMonth.filter((w) => w.uid === uid);
  const first = m.getDay();
  const n = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
  const goalN = 4 * goal;
  const selectedRestDay = restDays.find((r) => r.uid === uid && r.date === sel);
  const selectedHasWorkout = workouts.some((w) => w.uid === uid && w.date === sel);
  const adjacentRestDay = restDays.some((r) => r.uid === uid && (r.date === addDays(sel, -1) || r.date === addDays(sel, 1)));
  const canLogRestDay = sel <= today() && !selectedHasWorkout && !selectedRestDay && !adjacentRestDay;

  return (
    <div className="space-y-5 max-w-2xl mx-auto view-enter">
      <div>
        <div className="flex justify-between text-xs app-muted mb-1.5 font-semibold">
          <span>Monthly goal</span>
          <span className="tabular-nums text-zinc-300">{mine.length}/{goalN}</span>
        </div>
        <div className="h-2 bg-zinc-800/90 rounded-full overflow-hidden">
          <div className="progress-fill h-full bg-emerald-400 rounded-full" style={{ width: `${Math.min(100, (mine.length / goalN) * 100)}%` }} />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Ghost className="!px-3.5" onClick={() => setM(new Date(m.getFullYear(), m.getMonth() - 1, 1))}>‹</Ghost>
        <b className="flex-1 text-center text-base tracking-tight">{m.toLocaleString("default", { month: "long", year: "numeric" })}</b>
        <Ghost className="!px-3.5" onClick={() => setM(new Date(m.getFullYear(), m.getMonth() + 1, 1))}>›</Ghost>
        <Ghost className="!px-3 text-xs" onClick={() => { const t = new Date(); setM(new Date(t.getFullYear(), t.getMonth(), 1)); setSel(today()); }}>Today</Ghost>
      </div>

      <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#111312] border border-white/[0.06]">
        {[["me", "My workouts"], ["squad", "Squad view"]].map(([k, l]) => (
          <button
            key={k}
            onClick={() => setScope(k)}
            className={`tactile py-2 rounded-xl text-sm font-bold ${scope === k ? "bg-[#17281d] text-emerald-300 border border-emerald-400/35" : "text-zinc-400 hover:text-zinc-200"}`}
          >
            {l}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] app-muted font-bold">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <div key={i} className="pb-1">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) {
            return <div key={i} />;
          }
          const ws = inMonth.filter((w) => w.date === d && (scope === "squad" || w.uid === uid));
          const isRestDay = scope === "me" && restDays.some((r) => r.uid === uid && r.date === d);
          return (
            <button
              key={d}
              onClick={() => setSel(d)}
              className={`tactile aspect-square rounded-xl p-1 flex flex-col items-center justify-between text-xs border ${sel === d ? "border-emerald-400 ring-2 ring-emerald-400/30" : "border-white/[0.05]"} ${d === today() ? "bg-[#1a1f1c]" : "bg-[#111312]"} ${scope === "me" && ws.length ? "!bg-emerald-400/15 !border-emerald-400/30" : ""} ${isRestDay ? "!bg-sky-400/15 !border-sky-400/30" : ""}`}
            >
              <span className="text-zinc-200 font-bold tabular-nums">{+d.slice(8)}</span>
              {scope === "me" ? (
                ws[0] ? (
                  <span className="text-[9px] text-emerald-300 font-bold leading-none truncate max-w-full">
                    {ws[0].split}{ws.some((w) => w.prs) && "★"}
                  </span>
                ) : isRestDay ? (
                  <span className="text-[9px] text-sky-300 font-bold leading-none">REST</span>
                ) : null
              ) : (
                <div className="flex flex-wrap justify-center gap-px">
                  {[...new Set(ws.map((w) => w.uid))].slice(0, 4).map((u) => <span key={u} className="text-[9px]">{profiles[u]?.emoji}</span>)}
                </div>
              )}
            </button>
          );
        })}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 mb-3.5">
          <b className="text-base tabular-nums">{sel}</b>
          <button
            className="tactile ml-auto text-xs rounded-xl px-3 py-2 border border-emerald-400/30 text-emerald-300 bg-emerald-400/10 font-bold"
            onClick={() => setImportOpen(true)}
          >
            Import FitNotes CSV
          </button>
          <Primary className="!py-2 text-xs" onClick={() => onDeploy(sel)}>Quick-deploy</Primary>
        </div>

        {scope === "me" && (
          <div className="mb-3.5 flex flex-wrap items-center gap-2">
            {selectedRestDay ? (
              <>
                <span className="text-xs rounded-xl px-3 py-2 bg-sky-400/10 border border-sky-300/25 text-sky-200 font-bold">✓ Rest day logged</span>
                <button className="tactile text-xs text-rose-300 hover:text-rose-200 px-2 py-2" onClick={() => onDeleteRestDay(selectedRestDay)}>Remove rest day</button>
              </>
            ) : (
              <button
                disabled={!canLogRestDay}
                title={adjacentRestDay ? "Only one rest day in a row is allowed" : selectedHasWorkout ? "A workout is already logged for this date" : sel > today() ? "Future rest days cannot be logged" : ""}
                onClick={() => onLogRestDay(sel)}
                className="tactile text-xs rounded-xl px-3 py-2 border border-sky-300/25 bg-sky-400/10 text-sky-200 font-bold disabled:opacity-35 disabled:cursor-not-allowed"
              >
                Log rest day
              </button>
            )}
            <span className="text-[11px] app-muted">One consecutive rest day maximum.</span>
          </div>
        )}

        {workouts.filter((w) => w.date === sel).map((w) => (
          <div key={w.id} className="border-t border-white/[0.07] py-3 text-sm space-y-1.5">
            <button className="tactile flex items-center gap-2" onClick={() => onProfile(w.uid)}>
              <Avatar p={profiles[w.uid]} size="w-6 h-6" text="text-xs" />
              <b>{profiles[w.uid]?.name}</b>
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-zinc-300 flex-1 min-w-[12rem]">
                {w.title} · {w.importedFrom ? "duration unavailable" : `${w.duration}min`}
                {w.startClock && w.endClock ? ` · ${w.startClock}–${w.endClock}` : ""}
                {w.importedFrom ? " · FitNotes import" : ""} · {w.intensity}
                {w.prs > 0 && <span className="text-amber-300 font-bold"> · {w.prs} PR ★</span>}
              </div>
              {w.uid === uid && (
                <div className="flex items-center gap-1.5">
                  <button onClick={() => onEdit(w)} className="tactile inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-emerald-400/15 text-emerald-300 font-bold">
                    <Pencil size={12} /> Edit
                  </button>
                  {deleteTarget === w.id ? (
                    <>
                      <button
                        onClick={async () => { await onDelete(w); setDeleteTarget(null); }}
                        className="tactile inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-300 font-bold"
                      >
                        <Trash2 size={12} /> Confirm
                      </button>
                      <button onClick={() => setDeleteTarget(null)} className="tactile text-xs app-muted px-1.5">Cancel</button>
                    </>
                  ) : (
                    <button onClick={() => setDeleteTarget(w.id)} className="tactile inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 font-bold">
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="text-xs app-muted">{w.exercises.map((e) => e.name).join(", ")}</div>
            {w.note && <div className="text-xs italic text-zinc-500">"{w.note}"</div>}
          </div>
        ))}

        {selectedRestDay && <div className="border-t border-sky-300/15 py-3 text-sm text-sky-200">☾ Rest day · counts toward your consistency streak</div>}
        {!workouts.some((w) => w.date === sel) && !selectedRestDay && <p className="text-sm app-muted py-1">No workouts logged this day.</p>}
        <div className="flex flex-wrap gap-2 mt-3">
          {templates.slice(0, 4).map((t) => (
            <button key={t.id} onClick={() => onDeploy(sel)} className="tactile text-xs px-3 py-1.5 rounded-full bg-[#171a19] border border-white/[0.07] text-zinc-300 hover:border-emerald-400/35">
              {t.name}
            </button>
          ))}
        </div>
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
    if (!file) {
      return;
    }
    setError("");
    setResult(null);
    setSessions(null);
    setFileName(file.name);
    try {
      const parsed = parseFitNotesSessions(await file.text(), "2026-12-01");
      if (!parsed.length) {
        throw new Error("No sessions dated December 2026 or later were found in this CSV.");
      }
      setSessions(parsed);
    } catch (e) {
      setError(e.message || "Could not read this CSV.");
    }
  };
  const importNow = async () => {
    if (!available.length) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await onImport(available);
      setResult(r);
    } catch (e) {
      setError(e.message || "Import failed. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Import FitNotes history" onClose={onClose}>
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] p-3.5 text-xs text-emerald-100">
          Importing into your currently signed-in Sieben profile. Only sessions from <b>December 2026 onward</b> are included.
        </div>
        <label className="tactile block rounded-2xl border border-dashed border-zinc-600 p-5 text-center cursor-pointer hover:border-emerald-400/60">
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => readFile(e.target.files?.[0])} />
          <span className="text-sm font-bold text-emerald-300">Choose FitNotes CSV</span>
          <span className="block text-xs app-muted mt-1">{fileName || "Select the export file from your device"}</span>
        </label>
        {error && <p className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-xl p-3">{error}</p>}
        {sessions && (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-[#161918] border border-white/[0.06] p-2.5"><b className="block text-xl tabular-nums">{sessions.length}</b><span className="text-[10px] app-muted">Sessions found</span></div>
              <div className="rounded-xl bg-[#161918] border border-white/[0.06] p-2.5"><b className="block text-xl text-emerald-300 tabular-nums">{available.length}</b><span className="text-[10px] app-muted">Ready to import</span></div>
              <div className="rounded-xl bg-[#161918] border border-white/[0.06] p-2.5"><b className="block text-xl text-amber-300 tabular-nums">{skipped.length}</b><span className="text-[10px] app-muted">Already logged</span></div>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {sessions.map((s) => (
                <div key={s.date} className="rounded-xl bg-[#161918] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <b className="text-sm tabular-nums">{s.date}</b>
                    <span className={`text-[10px] font-bold ${existingDates.has(s.date) ? "text-amber-300" : "text-emerald-300"}`}>
                      {existingDates.has(s.date) ? "SKIP · DATE EXISTS" : "READY"}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-300 mt-1">{s.title}</p>
                  <p className="text-[11px] app-muted mt-1 tabular-nums">{s.exercises.length} exercises · {s.exercises.reduce((n, e) => n + e.sets.length, 0)} sets</p>
                </div>
              ))}
            </div>
            <p className="text-[11px] app-muted">Weights are stored in kg. Imported sessions are marked complete; the CSV does not provide start/end times or workout duration, so those remain blank. Existing workouts on the same date will not be overwritten.</p>
          </>
        )}
        {result && (
          <div className="rounded-xl bg-emerald-400/10 border border-emerald-400/25 p-3.5 text-sm text-emerald-200">
            Imported {result.imported} session(s). {result.skipped} date(s) were skipped because a workout already existed.
          </div>
        )}
        <div className="flex gap-2">
          <Ghost className="flex-1" onClick={onClose}>Close</Ghost>
          <Primary className="flex-1" disabled={!available.length || busy} onClick={importNow}>
            {busy ? "Importing…" : `Import ${available.length} session${available.length === 1 ? "" : "s"}`}
          </Primary>
        </div>
      </div>
    </Modal>
  );
}

function LeaderboardTab({ uid, rows, end, crown, onProfile }) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(false);
  const [draft, setDraft] = useState("");
  const iAmKing = crown.uid === uid;
  const king = rows.find((r) => r.uid === crown.uid);
  const saveTitle = async () => {
    await setDoc(doc(pub("settings"), "champion"), { uid, title: draft.trim().slice(0, 40) });
    setEditTitle(false);
  };
  const sorted = [...rows].sort((a, b) => b.consistency - a.consistency);
  const days = Math.ceil((new Date(end + "T23:59:59") - new Date()) / 86400000);
  return (
    <div className="space-y-5 max-w-2xl mx-auto view-enter">
      <Card className="text-center">
        <div className="text-xs font-bold uppercase tracking-widest app-muted">Semester finale</div>
        <div className="text-5xl font-black text-emerald-400 mt-1 tabular-nums">{Math.max(0, days)}</div>
        <div className="text-sm text-zinc-300 mt-0.5 tabular-nums">days left · ends {end}</div>
        <button className="tactile text-xs underline app-muted hover:text-zinc-200 mt-2" onClick={() => setEditing(!editing)}>Edit end date</button>
        {editing && (
          <div className="mt-3 max-w-[200px] mx-auto">
            <Input type="date" className="w-full" value={end} onChange={(e) => setDoc(doc(pub("settings"), "challenge"), { semesterEnd: e.target.value })} />
          </div>
        )}
      </Card>

      {king && (
        <Card className="text-center !border-amber-400/45">
          <div className="text-xs font-bold uppercase tracking-wider text-amber-400">👑 Reigning consistency champion</div>
          <div className="font-black text-xl mt-1 tracking-tight">{king.profile?.name}</div>
          {crown.title && <div className="text-amber-300 italic mt-0.5">"{crown.title}"</div>}
          {iAmKing && !editTitle && (
            <button className="tactile text-xs underline app-muted hover:text-zinc-200 mt-2" onClick={() => { setDraft(crown.title); setEditTitle(true); }}>
              {crown.title ? "Change your title" : "Set your title"}
            </button>
          )}
          {iAmKing && editTitle && (
            <div className="flex gap-2 mt-3 max-w-sm mx-auto">
              <Input className="flex-1" maxLength={40} placeholder="e.g. Iron Warden of Room 12" value={draft} onChange={(e) => setDraft(e.target.value)} />
              <Primary onClick={saveTitle}>Save</Primary>
            </div>
          )}
          {iAmKing && <p className="text-[11px] app-muted mt-2">The crown goes to whoever has the highest consistency points.</p>}
        </Card>
      )}

      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="app-kicker">Consistency leaderboard</p>
          <h2 className="text-xl font-black tracking-tight mt-0.5">Show up. Stay consistent.</h2>
        </div>
        <div className="text-right">
          <p className="text-[10px] app-muted uppercase tracking-wider font-bold">Your growth points</p>
          <p className="text-lg font-black text-cyan-300 tabular-nums">{fmt(rows.find((r) => r.uid === uid)?.growthScore || 0)}</p>
          <p className="text-[10px] text-zinc-500">display only · not ranked</p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5 items-end">
        {[1, 0, 2].map((i) => sorted[i] && (
          <button
            key={i}
            onClick={() => onProfile(sorted[i].uid)}
            className={`tactile bg-[#111312] rounded-2xl p-3.5 text-center border ${i === 0 ? "border-amber-400/70 pb-8" : "border-white/[0.08]"}`}
          >
            <div className="text-xl mb-1">{["🥇", "🥈", "🥉"][i]}</div>
            <Avatar p={sorted[i].profile} size="w-12 h-12 mx-auto" text="text-2xl" />
            <div className="text-sm font-bold truncate mt-2">{sorted[i].profile?.name}</div>
            <div className="text-xs text-emerald-400 font-bold tabular-nums mt-0.5">{fmt(sorted[i].consistency)} pts</div>
          </button>
        ))}
      </div>

      <Card className="overflow-x-auto !p-3 sm:!p-5">
        <div className="text-xs app-muted mb-3">Growth points are shown for reference only and never affect rank.</div>
        <table className="w-full text-sm">
          <thead>
            <tr className="app-muted text-[11px] uppercase tracking-wider text-left">
              <th className="pb-2.5">#</th>
              <th className="pb-2.5">Name</th>
              <th className="pb-2.5">Wkts</th>
              <th className="pb-2.5 hidden sm:table-cell">Streak</th>
              <th className="pb-2.5">Growth pts</th>
              <th className="pb-2.5 hidden sm:table-cell">PRs</th>
              <th className="pb-2.5 text-right">Consistency pts</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => (
              <tr key={r.uid} className="border-t border-white/[0.06] hover:bg-white/[0.025] cursor-pointer transition" onClick={() => onProfile(r.uid)}>
                <td className="py-3 font-bold tabular-nums app-muted">{i + 1}</td>
                <td className="py-3 pr-2 max-w-[9.5rem]">
                  <div className="truncate font-semibold text-zinc-100">{r.profile?.name}</div>
                  <div className="sm:hidden text-[10px] app-muted tabular-nums">🔥{r.streak} · {r.prs} PRs</div>
                  {r.uid === crown.uid && <span className="text-amber-400 text-xs block">👑 {crown.title}</span>}
                  {r.uid === uid && <span className="text-[10px] font-black bg-emerald-400 text-zinc-950 rounded px-1.5 py-0.5 inline-block mt-0.5">YOU</span>}
                </td>
                <td className="py-3 tabular-nums">{r.total}</td>
                <td className="py-3 hidden sm:table-cell tabular-nums">{r.streak}</td>
                <td className="py-3 text-cyan-300 tabular-nums">{fmt(r.growthScore)}</td>
                <td className="py-3 hidden sm:table-cell tabular-nums">{r.prs}</td>
                <td className="py-3 text-right font-extrabold text-emerald-400 tabular-nums">{fmt(r.consistency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function ProfileDrawer({ row, workouts, onClose }) {
  const tops = Object.entries(row.series).map(([n, p]) => [n, Math.max(...p.map((x) => x.v))]).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return (
    <Modal title={row.profile?.name || "Roommate"} onClose={onClose}>
      <div className="flex items-center gap-3.5 mb-5">
        <Avatar p={row.profile} size="w-14 h-14" text="text-3xl" />
        <div className="text-sm text-zinc-300 tabular-nums">
          {row.total} sessions · <Flame size={13} className="inline text-amber-400" /> {row.streak} · {fmt(row.growth, 1)}% growth · {row.prs} PRs
        </div>
      </div>
      <p className="text-xs font-bold uppercase tracking-wider app-muted mb-2">Last 12 weeks</p>
      <div className="overflow-x-auto pb-1"><Heatmap dates={row.dates} /></div>
      <p className="text-xs font-bold uppercase tracking-wider app-muted mt-5 mb-2">Top estimated 1RMs</p>
      <div className="space-y-1.5">
        {tops.map(([n, v]) => (
          <div key={n} className="flex justify-between text-sm bg-[#161918] border border-white/[0.05] rounded-xl px-3 py-2">
            <span>{n}</span>
            <b className="text-cyan-400 tabular-nums">{fmt(v)} kg</b>
          </div>
        ))}
      </div>
      <p className="text-xs font-bold uppercase tracking-wider app-muted mt-5 mb-2">Recent sessions</p>
      <div className="space-y-1.5">
        {workouts.filter((w) => w.uid === row.uid).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4).map((w) => (
          <div key={w.id} className="text-sm text-zinc-300 bg-[#161918] border border-white/[0.05] rounded-xl px-3 py-2 tabular-nums">
            {w.date} · {w.title}
          </div>
        ))}
      </div>
    </Modal>
  );
}

function FeedTab({ uid, workouts, profiles, crown, onProfile }) {
  const react = (w, e) => updateDoc(doc(pub("workouts"), w.id), { [`reactions.${e}`]: (w.reactions?.[e] || []).includes(uid) ? arrayRemove(uid) : arrayUnion(uid) });
  const list = [...workouts].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  if (!list.length) {
    return <Card className="max-w-2xl mx-auto view-enter"><p className="text-sm app-muted">Nothing logged yet. Be the first to post a session.</p></Card>;
  }
  return (
    <div className="space-y-3.5 max-w-2xl mx-auto view-enter">
      {list.map((w) => (
        <Card key={w.id}>
          <button className="tactile flex items-center gap-2.5 mb-2.5" onClick={() => onProfile(w.uid)}>
            <Avatar p={profiles[w.uid]} />
            <div className="text-left">
              <b className="text-sm">{profiles[w.uid]?.name}</b>
              {w.uid === crown.uid && <span className="text-amber-400 text-xs ml-1.5">👑 {crown.title}</span>}
              <div className="text-xs app-muted tabular-nums">{w.date} · {w.duration}min · {w.intensity}</div>
            </div>
          </button>
          <div className="font-bold text-base">
            {w.title} <span className="text-xs app-muted font-normal">{w.split}</span>
            {w.prs > 0 && <span className="ml-2 text-xs font-extrabold bg-amber-400 text-zinc-950 rounded-full px-2 py-0.5">{w.prs} PR</span>}
          </div>
          {w.note && <p className="text-sm italic app-muted mt-1">"{w.note}"</p>}
          <div className="grid grid-cols-2 gap-1.5 my-3 text-xs">
            {w.exercises.map((e, i) => (
              <div key={i} className="bg-[#161918] border border-white/[0.05] rounded-xl px-2.5 py-1.5 truncate">
                {e.sets.some((s) => s.pr) && <Star size={12} className="inline text-amber-400 mr-1" />}
                {e.name} · {e.sets.length} sets
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            {["🔥", "💪", "🏆"].map((e) => {
              const l = w.reactions?.[e] || [];
              return (
                <button
                  key={e}
                  onClick={() => react(w, e)}
                  className={`tactile px-3 py-1.5 rounded-full text-sm tabular-nums ${l.includes(uid) ? "bg-emerald-400/20 ring-1 ring-emerald-400 text-emerald-200" : "bg-[#171a19] border border-white/[0.06]"}`}
                >
                  {e} {l.length}
                </button>
              );
            })}
          </div>
        </Card>
      ))}
    </div>
  );
}

function StatsTab({ me, rows }) {
  const lifts = Object.keys(me.series);
  const [lift, setLift] = useState("");
  const cur = lift || lifts[0];
  const base = me.profile?.baselines?.[cur];
  const data = (me.series[cur] || []).map((p) => ({ date: p.date.slice(5), v: +fmt(p.v, 1) }));
  if (base) {
    data.unshift({ date: "start", v: +base });
  }
  return (
    <div className="space-y-4 max-w-2xl mx-auto view-enter">
      <div className="grid grid-cols-2 gap-2.5">
        {[
          ["Sessions", me.total, "text-emerald-400"],
          ["Streak", me.streak, "text-amber-400"],
          ["Avg growth", fmt(me.growth, 1) + "%", "text-cyan-400"],
          ["PRs", me.prs, "text-amber-400"],
        ].map(([l, v, c]) => (
          <Card key={l}>
            <div className={`text-3xl font-black tabular-nums ${c}`}>{v}</div>
            <div className="text-xs app-muted font-semibold mt-0.5">{l}</div>
          </Card>
        ))}
      </div>
      <Card>
        <p className="text-sm font-bold mb-3">12-week consistency</p>
        <div className="overflow-x-auto"><Heatmap dates={me.dates} /></div>
      </Card>
      <Card>
        <div className="flex items-center mb-3 gap-2">
          <p className="text-sm font-bold flex-1">Estimated 1RM</p>
          <select className="app-input text-sm px-2.5 py-1.5 outline-none" value={cur || ""} onChange={(e) => setLift(e.target.value)}>
            {lifts.map((l) => <option key={l} className="bg-zinc-900">{l}</option>)}
          </select>
        </div>
        {data.length ? (
          <div className="h-52">
            <ResponsiveContainer>
              <LineChart data={data}>
                <XAxis dataKey="date" stroke="#71717a" fontSize={11} />
                <YAxis stroke="#71717a" fontSize={11} domain={["auto", "auto"]} />
                <Tooltip contentStyle={{ background: "#111312", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 12 }} />
                <Line dataKey="v" stroke="#22d3ee" strokeWidth={2.5} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-sm app-muted">Complete some sets to see your strength curve.</p>
        )}
      </Card>
      <Card>
        <p className="text-sm font-bold mb-3">Sessions by roommate</p>
        <div className="h-48">
          <ResponsiveContainer>
            <BarChart data={rows.map((r) => ({ name: r.profile?.name || "?", s: r.total }))}>
              <XAxis dataKey="name" stroke="#71717a" fontSize={11} />
              <YAxis allowDecimals={false} stroke="#71717a" fontSize={11} />
              <Tooltip contentStyle={{ background: "#111312", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 12 }} />
              <Bar dataKey="s" fill="#4ade80" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}

const TABS = [
  ["profile", "Profile", UserCircle],
  ["calendar", "Calendar", CalendarDays],
  ["board", "Leaderboard", Trophy],
  ["templates", "Templates", LayoutList],
];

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
  const [statsOverviewOpen, setStatsOverviewOpen] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [champ, setChamp] = useState(undefined);

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);

  useEffect(() => {
    if (!user) {
      return;
    }
    let cancelled = false;
    localGet("drafts", user.uid).then((draft) => {
      if (cancelled || !draft?.session) {
        return;
      }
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
    if (!user) {
      return;
    }
    let cancelled = false;
    const syncPending = async () => {
      const pending = (await localGetAll("outbox")).filter((item) => item.uid === user.uid);
      for (const item of pending) {
        if (cancelled) {
          break;
        }
        try {
          await syncWorkoutOutboxItem(item);
        } catch (err) {
          console.warn("Workout remains in local sync queue", item.key, err);
        }
      }
    };
    syncPending();
    window.addEventListener("online", syncPending);
    return () => {
      cancelled = true;
      window.removeEventListener("online", syncPending);
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!user) {
      return;
    }
    const u1 = onSnapshot(pub("profiles"), (s) => setProfiles(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))));
    const u2 = onSnapshot(pub("workouts"), (s) => {
      const docs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      const groups = new Map();
      docs.forEach((w) => {
        if (!w.uid || !w.date) {
          return;
        }
        const key = `${w.uid}__${w.date}`;
        if (!groups.has(key)) {
          groups.set(key, []);
        }
        groups.get(key).push(w);
      });
      const duplicateIds = [];
      groups.forEach((items) => {
        if (items.length < 2) {
          return;
        }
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
    if (user && topUid === user.uid && champ !== undefined && champ?.uid !== user.uid) {
      setDoc(doc(pub("settings"), "champion"), { uid: user.uid, title: "" });
    }
  }, [topUid, champ, user?.uid]);

  if (user === undefined || (user && profiles === null)) {
    return (
      <div className="min-h-screen bg-[#090a0a] text-zinc-400 flex items-center justify-center gap-2.5 text-sm font-semibold">
        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
        Loading…
      </div>
    );
  }
  if (!user) {
    return <AuthScreen />;
  }
  const profile = profiles[user.uid];
  if (!profile) {
    return (
      <div className="min-h-screen bg-[#090a0a] text-zinc-100 p-6 max-w-md mx-auto">
        <style>{APP_STYLES}</style>
        <div className="app-card p-6 view-enter">
          <h2 className="text-2xl font-black tracking-tight mb-4">Set up your competitor profile</h2>
          <Onboarding uid={user.uid} />
        </div>
      </div>
    );
  }
  const me = rows.find((r) => r.uid === user.uid);
  const deploy = (templateOrDate, maybeDate) => {
    if (templateOrDate === "templates") {
      setTab("templates");
      return;
    }
    const isTemplate = templateOrDate && typeof templateOrDate === "object";
    setEditWorkout(null);
    setWorkoutTabMounted(true);
    if (!workoutTabMounted) {
      setWorkoutPaused(false);
    }
    setDeployTemplate(isTemplate ? templateOrDate : null);
    setFreestyleStart(!isTemplate);
    setDeployDate(isTemplate ? (maybeDate || today()) : (maybeDate || templateOrDate || today()));
    setTab("activeWorkout");
  };
  const navigateTo = (nextTab) => setTab(nextTab);

  return (
    <div className="app-shell pb-28 overflow-x-hidden">
      <style>{APP_STYLES}</style>
      <header className="app-header sticky top-0 z-40 h-16 border-b flex items-center px-4 sm:px-6 gap-3">
        <img src="/logo.png" alt="" className="h-8 w-auto" />
        <b className="app-brand font-black text-lg">Sieben<span className="text-emerald-400">.</span></b>
        {tab === "activeWorkout" && (
          <button onClick={() => navigateTo("profile")} className="tactile text-xs text-emerald-300 font-bold px-2.5 py-1.5 rounded-lg bg-emerald-400/10">
            ← Profile
          </button>
        )}
        {tab !== "activeWorkout" && workoutPaused && (
          <button
            onClick={() => setTab("activeWorkout")}
            className="tactile text-[11px] font-bold text-amber-200 bg-amber-400/10 border border-amber-400/30 rounded-lg px-2.5 py-1.5"
          >
            Ⅱ Paused · Resume
          </button>
        )}
        <nav className="hidden md:flex gap-1 ml-4">
          {TABS.map(([k, l]) => (
            <button
              key={k}
              onClick={() => navigateTo(k)}
              className={`tactile px-3.5 py-2 rounded-xl text-sm font-bold ${tab === k ? "app-tab-active" : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]"}`}
            >
              {l}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => setStatsOverviewOpen(true)}
            aria-label="Monthly overview"
            title="Monthly overview"
            className="tactile app-secondary px-2.5 py-2 flex items-center gap-1.5 text-xs font-bold text-emerald-300"
          >
            <BarChart3 size={16} />
            <span className="hidden sm:inline">Stats</span>
          </button>
          <button className="tactile flex items-center gap-2 rounded-full p-1 pr-2 hover:bg-white/[0.05]" onClick={() => setAccount(true)}>
            <Avatar p={profile} size="w-8 h-8" text="text-base" />
            <span className="text-sm font-semibold text-zinc-300 hidden sm:block">{profile.name}</span>
          </button>
        </div>
      </header>

      <main className="app-main mx-auto">
        {tab === "profile" && (
          <ProfileTab me={me} profile={profile} workouts={workouts} rows={rows} crown={crown} templates={templates} onDeploy={deploy} onProfile={(id) => setDrawer(id)} />
        )}
        {workoutTabMounted && (
          <div style={{ display: tab === "activeWorkout" ? "block" : "none" }}>
            <WorkoutTab
              uid={user.uid}
              templates={templates}
              customExercises={customExercises}
              workouts={workouts}
              leaderboardRows={rows}
              profile={profile}
              initialDate={deployDate}
              initialTemplate={deployTemplate}
              initialFreestyle={freestyleStart}
              initialWorkout={editWorkout}
              recoveryDraft={recoveryDraft}
              onDraftRecovered={() => setRecoveryDraft(null)}
              isActive={tab === "activeWorkout"}
              onPauseChange={setWorkoutPaused}
              onTemplateStarted={() => { setDeployTemplate(null); setFreestyleStart(false); }}
              onEditComplete={() => { setEditWorkout(null); setWorkoutPaused(false); }}
            />
          </div>
        )}
        {tab === "templates" && <TemplatesTab uid={user.uid} templates={templates} customExercises={customExercises} onDeploy={deploy} />}
        {tab === "calendar" && (
          <CalendarTab
            uid={user.uid}
            workouts={workouts}
            restDays={restDays}
            profiles={profiles}
            templates={templates}
            goal={profile.weeklyGoal}
            onDeploy={deploy}
            onProfile={(id) => setDrawer(id)}
            onLogRestDay={async (date) => {
              try {
                if (workouts.some((w) => w.uid === user.uid && w.date === date)) {
                  throw new Error("A workout is already logged for this date.");
                }
                if (restDays.some((r) => r.uid === user.uid && (r.date === addDays(date, -1) || r.date === addDays(date, 1)))) {
                  throw new Error("Only one rest day in a row is allowed.");
                }
                if (date > today()) {
                  throw new Error("Future rest days cannot be logged.");
                }
                const ref = doc(pub("restDays"), `${user.uid}_${date}`);
                const prevRef = doc(pub("restDays"), `${user.uid}_${addDays(date, -1)}`);
                const nextRef = doc(pub("restDays"), `${user.uid}_${addDays(date, 1)}`);
                await runTransaction(db, async (tx) => {
                  const [existing, previous, next] = await Promise.all([tx.get(ref), tx.get(prevRef), tx.get(nextRef)]);
                  if (existing.exists()) {
                    throw new Error("A rest day is already logged for this date.");
                  }
                  if (previous.exists() || next.exists()) {
                    throw new Error("Only one rest day in a row is allowed.");
                  }
                  tx.set(ref, { uid: user.uid, date, createdAt: Date.now(), kind: "restDay" });
                });
              } catch (err) {
                console.error("Rest day log failed", err);
                window.alert(err.message || "Could not log this rest day.");
              }
            }}
            onDeleteRestDay={async (r) => {
              try {
                await deleteDoc(doc(pub("restDays"), r.id));
              } catch (err) {
                console.error("Rest day delete failed", err);
                window.alert("Could not remove this rest day.");
              }
            }}
            onDelete={async (w) => {
              try {
                await deleteDoc(doc(pub("workouts"), w.id));
              } catch (err) {
                console.error("Workout delete failed", err);
                window.alert("Could not delete this workout. Please try again.");
              }
            }}
            onImport={async (sessions) => {
              const current = await getDocs(query(pub("workouts"), where("uid", "==", user.uid)));
              const dates = new Set(current.docs.map((d) => d.data().date));
              let imported = 0;
              let skipped = 0;
              for (const session of sessions) {
                if (dates.has(session.date)) {
                  skipped++;
                  continue;
                }
                const workoutRef = doc(pub("workouts"), `${user.uid}_${session.date}`);
                const payload = { ...session, uid: user.uid, createdAt: Date.now(), reactions: {}, importedFrom: "FitNotes", importedAt: Date.now() };
                const didImport = await runTransaction(db, async (tx) => {
                  const existing = await tx.get(workoutRef);
                  if (existing.exists()) {
                    return false;
                  }
                  tx.set(workoutRef, payload);
                  return true;
                });
                if (didImport) {
                  imported++;
                  dates.add(session.date);
                } else {
                  skipped++;
                }
              }
              return { imported, skipped };
            }}
            onEdit={(w) => {
              setWorkoutTabMounted(true);
              setWorkoutPaused(false);
              setEditWorkout(w);
              setDeployTemplate(null);
              setFreestyleStart(false);
              setDeployDate(w.date);
              setTab("activeWorkout");
            }}
          />
        )}
        {tab === "board" && <LeaderboardTab uid={user.uid} rows={rows} end={end} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "feed" && <FeedTab uid={user.uid} workouts={workouts} profiles={profiles} crown={crown} onProfile={(id) => setDrawer(id)} />}
        {tab === "stats" && <StatsTab me={me} rows={rows} />}
      </main>

      <nav className="app-nav app-mobile-nav md:hidden fixed bottom-0 inset-x-0 z-40 border-t grid grid-cols-4 pb-[env(safe-area-inset-bottom)]">
        {TABS.map(([k, l, I]) => (
          <button
            key={k}
            onClick={() => navigateTo(k)}
            className={`tactile py-3 flex flex-col items-center gap-1 text-[10px] font-bold ${tab === k ? "app-tab-active" : "text-zinc-500"}`}
          >
            <I size={20} />
            {l}
          </button>
        ))}
      </nav>

      {statsOverviewOpen && (
        <StatsOverviewModal
          uid={user.uid}
          workouts={workouts}
          restDays={restDays}
          me={me}
          goal={profile.weeklyGoal}
          onClose={() => setStatsOverviewOpen(false)}
        />
      )}
      {account && <AccountModal user={user} profile={profile} onClose={() => setAccount(false)} />}
      {drawer && rows.find((r) => r.uid === drawer) && (
        <ProfileDrawer row={rows.find((r) => r.uid === drawer)} workouts={workouts} onClose={() => setDrawer(null)} />
      )}
    </div>
  );
}