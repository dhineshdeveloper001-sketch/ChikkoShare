import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { NetworkMode, FSMState } from '../../../shared/types';

interface RoomState {
  roomId: string | null;
  token: string | null;
  isSignalingConnected: boolean;
  peerConnected: boolean;
  networkMode: NetworkMode;
  fsmState: FSMState;

  setRoom: (roomId: string, token: string) => void;
  setSignalingConnected: (v: boolean) => void;
  setPeerConnected: (v: boolean) => void;
  setNetworkMode: (mode: NetworkMode) => void;
  setFsmState: (state: FSMState) => void;
  reset: () => void;
}

export const useRoomStore = create<RoomState>()(
  persist(
    (set) => ({
      roomId: null,
      token: null,
      isSignalingConnected: false,
      peerConnected: false,
      networkMode: 'detecting',
      fsmState: 'Idle',

      setRoom: (roomId, token) => set({ roomId, token }),
      setSignalingConnected: (isSignalingConnected) => set({ isSignalingConnected }),
      setPeerConnected: (peerConnected) => set({ peerConnected }),
      setNetworkMode: (networkMode) => set({ networkMode }),
      setFsmState: (fsmState) => set({ fsmState }),

      reset: () => set({
        roomId: null,
        token: null,
        peerConnected: false,
        networkMode: 'detecting',
        fsmState: 'Idle',
      }),
    }),
    {
      name: 'chikko-room-v3',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({ roomId: state.roomId, token: state.token }),
    }
  )
);
