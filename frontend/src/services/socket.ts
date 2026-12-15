import { io, Socket } from 'socket.io-client';
import { freshIdentityToken, getIdentity, isCurrentIdentity } from '../lib/browserIdentity';
import { Order, InventoryItem, PurchaseOrder, Shipment } from '../types';
import { isOidc } from '../config/deploymentProfile';

let socket: Socket | null = null;

/**
 * Initializes and establishes the socket.io connection securely.
 * @param getToken - Function resolving to a valid Clerk session token.
 * @returns A promise resolving to the established Socket instance.
 */
export const initSocket = async (): Promise<Socket> => {
  const identity = getIdentity();
  if (!identity) throw new Error('No verified socket identity.');
  await freshIdentityToken(identity);
  if (!isCurrentIdentity(identity)) throw new Error('Socket identity changed.');
  disconnectSocket();
  socket = io(import.meta.env['VITE_API_URL']?.replace(/\/api\/?$/, '') ?? window.location.origin, {
    withCredentials: isOidc,
    auth: (callback) => {
      if (isOidc) { callback({}); return; }
      void freshIdentityToken(identity).then(freshToken => {
        if (isCurrentIdentity(identity)) callback({ token: freshToken });
      }).catch(() => { if (isCurrentIdentity(identity)) disconnectSocket(); });
    },
    transports: ['websocket', 'polling'],
  });
  return socket;
};

/**
 * Returns the active socket instance.
 * @returns The active Socket or null if undefined.
 */
export const getSocket = (): Socket | null => {
  return socket;
};

/**
 * Attaches real-time listeners for Order occurrences.
 * @param callbacks - Event callbacks capturing live pushes.
 * @returns A cleanup function returning a void trace to unhook correctly.
 */
export const subscribeToOrders = (callbacks: {
  onCreated?: (order: Order) => void;
  onUpdated?: (order: Order) => void;
  onStatusChanged?: (order: Order) => void;
  onMaterialsUsed?: (data: { orderId: string }) => void;
}): (() => void) => {
  const activeSocket = socket;
  if (!activeSocket) return () => {};

  const { onCreated, onUpdated, onStatusChanged, onMaterialsUsed } = callbacks;

  if (onCreated) activeSocket.on('order:created', onCreated);
  if (onUpdated) activeSocket.on('order:updated', onUpdated);
  if (onStatusChanged) activeSocket.on('order:status-changed', onStatusChanged);
  if (onMaterialsUsed) activeSocket.on('order:materials-used', onMaterialsUsed);

  return () => {
    if (onCreated) activeSocket.off('order:created', onCreated);
    if (onUpdated) activeSocket.off('order:updated', onUpdated);
    if (onStatusChanged) activeSocket.off('order:status-changed', onStatusChanged);
    if (onMaterialsUsed) activeSocket.off('order:materials-used', onMaterialsUsed);
  };
};

/**
 * Tracks background changes inside the global inventory matrix securely.
 * @param callbacks - Action handlers responding to low stock bounds dynamically.
 * @returns An unsubscription handler explicitly matching the provided functions natively.
 */
export const subscribeToInventory = (callbacks: {
  onLowStock?: (item: InventoryItem) => void;
  onAdjusted?: (item: InventoryItem) => void;
}): (() => void) => {
  const activeSocket = socket;
  if (!activeSocket) return () => {};

  const { onLowStock, onAdjusted } = callbacks;

  if (onLowStock) activeSocket.on('inventory:low-stock', onLowStock);
  if (onAdjusted) activeSocket.on('inventory:adjusted', onAdjusted);

  return () => {
    if (onLowStock) activeSocket.off('inventory:low-stock', onLowStock);
    if (onAdjusted) activeSocket.off('inventory:adjusted', onAdjusted);
  };
};

export const subscribeToPurchaseOrders = (callbacks: {
  onReceived?: (po: PurchaseOrder) => void;
}): (() => void) => {
  const activeSocket = socket;
  if (!activeSocket) return () => {};

  const { onReceived } = callbacks;

  if (onReceived) activeSocket.on('po:received', onReceived);

  return () => {
    if (onReceived) activeSocket.off('po:received', onReceived);
  };
};

export const subscribeToShipments = (callbacks: {
  onUpdated?: (shipment: Shipment) => void;
}): (() => void) => {
  const activeSocket = socket;
  if (!activeSocket) return () => {};

  const { onUpdated } = callbacks;

  if (onUpdated) activeSocket.on('shipment:updated', onUpdated);

  return () => {
    if (onUpdated) activeSocket.off('shipment:updated', onUpdated);
  };
};

/**
 * Safely removes the socket connection implicitly freeing underlying Node connections elegantly.
 */
export const disconnectSocket = (): void => {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
};
