import { useEffect } from 'react';
import { useAuthStore } from '../../store/authStore';
import { initSocket, disconnectSocket } from '../../services/socket';

export function SocketInit(): null {
  const { identityKey, isTokenReady } = useAuthStore();

  useEffect(() => {
    if (!identityKey || !isTokenReady) return;
    const connect = async (): Promise<void> => {
      try {
        await initSocket();
      } catch {
        // Socket failure is non-fatal — app works without real-time updates
      }
    };

    void connect();

    return () => {
      disconnectSocket();
    };
  }, [identityKey, isTokenReady]);

  return null;
}
