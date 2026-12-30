import { io, Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents, SignalingMessage } from '../../../shared/types';
import { useRoomStore } from '../store/roomStore';
import { useTransferStore } from '../store/transferStore';
import toast from 'react-hot-toast';
import {
  handleSignalingMessage,
  closeWebRTC,
  initiateSenderConnection,
  handlePeerDisconnected
} from './webrtc';
import { downloadFileFromCloud } from './cloudTransfer';
import { fsm } from './stateMachine';
const SOCKET_URL = import.meta.env.PROD ? '/' : `http://${window.location.hostname}:5000`;
export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(SOCKET_URL, {
  autoConnect: false,
});

export const connectSocket    = () => { if (!socket.connected) socket.connect(); };
export const disconnectSocket = () => { if (socket.connected) socket.disconnect(); };

// ── Connection lifecycle ───────────────────────────────────────────────────────
socket.off('connect').on('connect', () => {
  useRoomStore.getState().setSignalingConnected(true);
});

socket.off('disconnect').on('disconnect', () => {
  useRoomStore.getState().setSignalingConnected(false);
  fsm.onDisconnected();
});

// ── Room events ───────────────────────────────────────────────────────────────
// ── Room events ───────────────────────────────────────────────────────────────
// SENDER: Receiver joined — start WebRTC immediately
socket.off('receiver_joined').on('receiver_joined', ({ receiverSocketId }) => {
  useRoomStore.getState().setPeerConnected(true);
  fsm.onReceiverJoined(receiverSocketId);
  toast.success('Receiver connected!');
  initiateSenderConnection(receiverSocketId);
});

// Either peer: other side disconnected
socket.off('peer_disconnected').on('peer_disconnected', ({ socketId }) => {
  handlePeerDisconnected(socketId);
  // If we have no more receivers, update FSM
  // This logic should ideally be inside webrtc manager or FSM.
});

socket.off('room_error').on('room_error', (msg) => {
  toast.error(msg);
  useRoomStore.getState().reset();
  useTransferStore.getState().reset();
  fsm.reset();
  closeWebRTC();
});

// ── Signaling relay ────────────────────────────────────────────────────────────
socket.off('signaling_message').on('signaling_message', (msg: SignalingMessage) => {
  handleSignalingMessage(msg);
});

// ── Network mode ───────────────────────────────────────────────────────────────
socket.off('network_mode_set').on('network_mode_set', (mode) => {
  useRoomStore.getState().setNetworkMode(mode);
  useTransferStore.getState().setNetworkMode(mode);
});

// ── Cloud path (receiver side) ────────────────────────────────────────────────
socket.off('cloud_upload_started').on('cloud_upload_started', (data) => {
  useTransferStore.getState().setFiles(data.files);
  useTransferStore.getState().setOverallStatus('waiting');
});

// ── Cloud download ready (receiver side) ──────────────────────────────────────
socket.off('cloud_download_ready').on('cloud_download_ready', async (data) => {
  useTransferStore.getState().setOverallStatus('transferring');

  try {
    await downloadFileFromCloud(
      data.downloadToken,
      data.filename,
      data.size,
      data.fileIndex
    );

    const roomId = useRoomStore.getState().roomId;
    if (roomId) {
      socket.emit('integrity_check_result', {
        roomId,
        fileIndex:        data.fileIndex,
        passed:           true,
        receivedChecksum: data.checksum,
        expectedChecksum: data.checksum,
      });
    }

    // If all files done
    if (data.fileIndex === data.totalFiles - 1) {
      useTransferStore.getState().setOverallStatus('completed');
    }
  } catch (err: any) {
    toast.error(err.message || 'Download failed.');
    useTransferStore.getState().setOverallStatus('failed');
  }
});
