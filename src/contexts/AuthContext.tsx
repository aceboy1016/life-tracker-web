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
        let active = true;
        let unsubscribe: (() => void) | undefined;

        // Start the external subscription asynchronously, including its error path.
        // Cleanup also cancels initialization during Strict Mode's setup/cleanup cycle.
        void Promise.resolve().then(() => {
            if (!active) return;
            try {
                const auth = getFirebaseAuth();
                unsubscribe = onAuthStateChanged(
                    auth,
                    (user) => {
                        if (!active) return;
                        setUser(user);
                        setLoading(false);
                    },
                    (error) => {
                        if (!active) return;
                        console.error('Auth state error:', error);
                        setLoading(false);
                    }
                );
            } catch (error) {
                if (!active) return;
                console.error('Firebase init error:', error);
                setLoading(false);
            }
        });

        return () => {
            active = false;
            unsubscribe?.();
        };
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
