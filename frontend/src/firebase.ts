import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";

const firebaseConfig = {
      projectId: "substrum-fire",
      appId: "1:188914282381:web:1cf15152bc069f2de257c4",
      storageBucket: "substrum-fire.firebasestorage.app",
      apiKey: "AIzaSyBAJ6EN5clYDiXrmCUZokbaRVdd0IhyZNA",
      authDomain: "substrum-fire.firebaseapp.com",
      messagingSenderId: "188914282381",
      measurementId: "G-TV29F70NLL"
    };

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);   
export const functions = getFunctions(app, "europe-west1"); // byt till din region om annan

export const loginWithGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
export const logout = () => signOut(auth);

export async function callFn<T = any>(
  name: string,
  payload: Record<string, any> = {}
): Promise<T> {
  const fn = httpsCallable<Record<string, any>, T>(functions, name);
  const res = await fn(payload);
  return res.data;
}
