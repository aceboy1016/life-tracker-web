'use client';

import {
    createContext,
    useContext,
    useEffect,
    useState,
    ReactNode,
} from 'react';
import {
    User,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    sendPasswordResetEmail,
} from 'firebase/auth';
import { getFirebaseAuth } from '@/lib/firebase';
import { disablePush } from '@/lib/notifications';

interface AuthContextType {
    user: User | null;
    loading: boolean;
    signIn: (email: string, password: string) => Promise<void>;
    signUp: (email: string, password: string) => Promise<void>;
    logOut: () => Promise<void>;
    resetPassword: (email: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        try {
            const auth = getFirebaseAuth();
            const unsubscribe = onAuthStateChanged(
                auth,
                (user) => {
                    setUser(user);
                    setLoading(false);
                },
                (error) => {
                    console.error('Auth state error:', error);
                    setLoading(false);
                }
            );
            return unsubscribe;
        } catch (error) {
            console.error('Firebase init error:', error);
            setLoading(false);
        }
    }, []);

    const signIn = async (email: string, password: string) => {
        await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
    };

    const signUp = async (email: string, password: string) => {
        await createUserWithEmailAndPassword(getFirebaseAuth(), email, password);
    };

    const logOut = async () => {
        if (user) await disablePush(user.uid);
        await signOut(getFirebaseAuth());
    };

    const resetPassword = async (email: string) => {
        await sendPasswordResetEmail(getFirebaseAuth(), email);
    };

    return (
        <AuthContext.Provider value={{ user, loading, signIn, signUp, logOut, resetPassword }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth must be used within AuthProvider');
    return context;
}
