import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { FileEntry, TransferRecord, TransferStatus, NetworkMode } from '../../../shared/types';

// ── Per-file transfer progress ────────────────────────────────────────────────
export interface FileTransferState {
  file: FileEntry;
  status: TransferStatus;
  bytesTransferred: number;
  speedBps: number;       // bytes/sec
  etaSeconds: number;
  progress: number;       // 0-100
}

export interface ReceiverProgressState {
  socketId: string;
  name?: string; // Optional: Device name like 'Samsung S24'
  progress: number;
  speedBps: number;
  etaSeconds: number;
  status: TransferStatus;
}

interface TransferStoreState {
  role: 'sender' | 'receiver' | null;

  // Batch of files being transferred
  files: FileEntry[];
  rawFiles: File[];
  totalBytes: number;
  fileStates: FileTransferState[];
  currentFileIndex: number;

  // Overall status
  overallStatus: TransferStatus;
  networkMode: NetworkMode;
  isPaused: boolean;
  receivers: Record<string, ReceiverProgressState>;

  // Aggregated progress (for display)
  totalBytesTransferred: number;
  overallSpeedBps: number;
  overallEtaSeconds: number;

  // History (persisted to localStorage)
  history: TransferRecord[];

  // Actions
  setRole: (role: 'sender' | 'receiver') => void;
  setFiles: (files: FileEntry[], rawFiles?: File[]) => void;
  setNetworkMode: (mode: NetworkMode) => void;
  setOverallStatus: (status: TransferStatus) => void;

  updateFileProgress: (index: number, bytesAdded: number, speedBps: number) => void;
  setFileStatus: (index: number, status: TransferStatus) => void;
  
  // Multi-receiver methods
  addReceiver: (socketId: string, name?: string) => void;
  updateReceiverProgress: (socketId: string, bytesAdded: number, speedBps: number) => void;
  setReceiverStatus: (socketId: string, status: TransferStatus) => void;
  removeReceiver: (socketId: string) => void;

  setPaused: (v: boolean) => void;
  cancel: () => void;

  addHistoryRecord: (record: Omit<TransferRecord, 'id'>) => void;
  clearHistory: () => void;
  reset: () => void;
}

export const useTransferStore = create<TransferStoreState>()(
  persist(
    (set) => ({
      role: null,
      files: [],
      rawFiles: [],
      totalBytes: 0,
      fileStates: [],
      currentFileIndex: 0,
      overallStatus: 'idle',
      networkMode: 'detecting',
      isPaused: false,
      receivers: {},
      totalBytesTransferred: 0,
      overallSpeedBps: 0,
      overallEtaSeconds: 0,
      history: [],

      setRole: (role) => set({ role }),

      setFiles: (files, rawFiles = []) => {
        const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
        const fileStates: FileTransferState[] = files.map((f) => ({
          file: f,
          status: 'idle',
          bytesTransferred: 0,
          speedBps: 0,
          etaSeconds: 0,
          progress: 0,
        }));
        set({
          files,
          rawFiles,
          totalBytes,
          fileStates,
          currentFileIndex: 0,
          overallStatus: 'idle',
          totalBytesTransferred: 0,
          overallSpeedBps: 0,
          overallEtaSeconds: 0,
        });
      },

      setNetworkMode: (networkMode) => set({ networkMode }),
      setOverallStatus: (overallStatus) => set({ overallStatus }),

      updateFileProgress: (index, bytesAdded, speedBps) => set((state) => {
        const newStates = [...state.fileStates];
        const curr = newStates[index];
        if (!curr) return {};

        const newBytes = curr.bytesTransferred + bytesAdded;
        const progress = curr.file.size > 0 ? Math.min((newBytes / curr.file.size) * 100, 100) : 0;
        const eta = speedBps > 0 ? (curr.file.size - newBytes) / speedBps : 0;

        newStates[index] = { ...curr, bytesTransferred: newBytes, speedBps, etaSeconds: eta, progress };

        // Recalculate overall
        const totalBytesTransferred = newStates.reduce((acc, s) => acc + s.bytesTransferred, 0);
        const overallSpeedBps = speedBps;
        const remaining = state.totalBytes - totalBytesTransferred;
        const overallEtaSeconds = speedBps > 0 ? remaining / speedBps : 0;

        return { fileStates: newStates, totalBytesTransferred, overallSpeedBps, overallEtaSeconds };
      }),

      setFileStatus: (index, status) => set((state) => {
        const newStates = [...state.fileStates];
        if (newStates[index]) {
          newStates[index] = { ...newStates[index], status };
        }
        // Advance currentFileIndex when a file completes
        const nextIndex = status === 'completed' ? index + 1 : state.currentFileIndex;
        return { fileStates: newStates, currentFileIndex: nextIndex };
      }),

      addReceiver: (socketId, name) => set((state) => ({
        receivers: {
          ...state.receivers,
          [socketId]: { socketId, name, progress: 0, speedBps: 0, etaSeconds: 0, status: 'idle' }
        }
      })),

      updateReceiverProgress: (socketId, bytesAdded, speedBps) => set((state) => {
        const receiver = state.receivers[socketId];
        if (!receiver) return {};
        // Note: For actual total bytes per receiver, we need to track bytes transferred per receiver
        // We'll calculate a simple progress here if we assume it's for the overall transfer for this receiver.
        return {};
      }),

      setReceiverStatus: (socketId, status) => set((state) => {
        const receiver = state.receivers[socketId];
        if (!receiver) return {};
        return {
          receivers: {
            ...state.receivers,
            [socketId]: { ...receiver, status }
          }
        };
      }),

      removeReceiver: (socketId) => set((state) => {
        const newReceivers = { ...state.receivers };
        delete newReceivers[socketId];
        return { receivers: newReceivers };
      }),

      setPaused: (isPaused) => set({ isPaused }),

      cancel: () => set((state) => ({
        overallStatus: 'cancelled',
        isPaused: false,
        fileStates: state.fileStates.map((s) =>
          s.status === 'transferring' || s.status === 'paused'
            ? { ...s, status: 'cancelled' }
            : s
        ),
      })),

      addHistoryRecord: (record) => set((state) => ({
        history: [
          { ...record, id: crypto.randomUUID() },
          ...state.history,
        ].slice(0, 200), // keep last 200 records
      })),

      clearHistory: () => set({ history: [] }),

      reset: () => {
        (window as any).__chikkoFiles = [];
        set({
          role: null,
          files: [],
          rawFiles: [],
          totalBytes: 0,
          fileStates: [],
          currentFileIndex: 0,
          overallStatus: 'idle',
          networkMode: 'detecting',
          isPaused: false,
          receivers: {},
          totalBytesTransferred: 0,
          overallSpeedBps: 0,
          overallEtaSeconds: 0,
        });
      },
    }),
    {
      name: 'chikko-transfer-v3',
      partialize: (state) => ({ history: state.history }),
    }
  )
);
