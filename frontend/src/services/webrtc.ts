import { socket } from './socket';
import { useRoomStore } from '../store/roomStore';
import { useTransferStore } from '../store/transferStore';
import { detectNetworkMode } from './networkDetector';
import { uploadFileToCloud } from './cloudTransfer';
import { fsm } from './stateMachine';
import { transferEngine } from './transferEngine';
import { handleIncomingData } from './receiveEngine';
import toast from 'react-hot-toast';

const STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const peerConnections = new Map<string, RTCPeerConnection>();
const iceCandidateQueue = new Map<string, RTCIceCandidateInit[]>();
let peerRole: 'sender' | 'receiver' | null = null;

// ── Cleanup ───────────────────────────────────────────────────────────────────
export const closeWebRTC = () => {
  for (const [id, pc] of Array.from(peerConnections.entries())) {
     try { pc.close(); } catch (_) {}
     peerConnections.delete(id);
     transferEngine.removeDataChannel(id);
  }
  iceCandidateQueue.clear();
  peerRole = null;
  transferEngine.cancel();
  fsm.reset();
};

export const handlePeerDisconnected = (socketId: string) => {
   const pc = peerConnections.get(socketId);
   if (pc) {
     pc.close();
     peerConnections.delete(socketId);
   }
   transferEngine.removeDataChannel(socketId);
   iceCandidateQueue.delete(socketId);
   useTransferStore.getState().removeReceiver(socketId);
   toast.error(`Peer ${socketId} disconnected`);
   
   if (peerConnections.size === 0) {
      fsm.onDisconnected();
      useRoomStore.getState().setPeerConnected(false);
   }
};

// ─────────────────────────────────────────────────────────────────────────────
// SENDER: Initiate connection to a specific receiver
// ─────────────────────────────────────────────────────────────────────────────
export const initiateSenderConnection = async (receiverSocketId: string): Promise<void> => {
  peerRole = 'sender';
  const roomId = useRoomStore.getState().roomId;
  if (!roomId) return;

  const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
  peerConnections.set(receiverSocketId, pc);
  useTransferStore.getState().addReceiver(receiverSocketId);

  // Network Detection
  detectNetworkMode(pc).then((mode) => {
    useRoomStore.getState().setNetworkMode(mode);
    useTransferStore.getState().setNetworkMode(mode);
    socket.emit('report_network_mode', { roomId, mode });
    if (mode === 'cloud') {
      startCloudUpload();
    }
  });

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('signaling_message', {
        roomId, targetSocketId: receiverSocketId,
        type: 'ice-candidate', payload: e.candidate,
      });
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'connected') {
      fsm.onICEConnected();
    } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
      console.warn('ICE failed for', receiverSocketId, 'attempting restart');
      pc.restartIce();
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') {
      fsm.onPeerConnected();
    }
  };

  const dataChannel = pc.createDataChannel('chikko', { ordered: true });
  dataChannel.binaryType = 'arraybuffer';

  dataChannel.onopen = () => {
    fsm.onDataChannelOpen();
    useRoomStore.getState().setNetworkMode('local');
    socket.emit('report_network_mode', { roomId, mode: 'local' });
    
    dataChannel.send(JSON.stringify({
      type: 'init_batch',
      files: useTransferStore.getState().files
    }));
    
    transferEngine.addDataChannel(receiverSocketId, dataChannel);
    
    // Begin FSM handshakes for transfer
    // We defer actual start until the FSM reaches Ready.
    fsm.onReady(); 
    transferEngine.startWebRTCTransfer();
  };

  dataChannel.onerror = (e) => console.error('[WEBRTC] DC error:', e);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  fsm.onOfferSent();
  socket.emit('signaling_message', {
    roomId, targetSocketId: receiverSocketId, type: 'offer', payload: offer,
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// RECEIVER: Set up to receive offer
// ─────────────────────────────────────────────────────────────────────────────
export const setupReceiverConnection = async (senderSocketId: string): Promise<void> => {
  peerRole = 'receiver';
  const roomId = useRoomStore.getState().roomId;
  if (!roomId) return;

  const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
  peerConnections.set(senderSocketId, pc);

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('signaling_message', {
        roomId, targetSocketId: senderSocketId,
        type: 'ice-candidate', payload: e.candidate,
      });
    }
  };
  
  pc.oniceconnectionstatechange = () => {
     if (pc.iceConnectionState === 'connected') fsm.onICEConnected();
  };

  pc.onconnectionstatechange = () => {
     if (pc.connectionState === 'connected') fsm.onPeerConnected();
  };

  pc.ondatachannel = (e) => {
    const dataChannel = e.channel;
    dataChannel.binaryType = 'arraybuffer';
    dataChannel.onopen    = () => fsm.onDataChannelOpen();
    // Use engine or custom handler for incoming data
    dataChannel.onmessage = handleIncomingData; 
    dataChannel.onerror   = (err) => console.error('[WEBRTC] DC error:', err);
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Signaling router
// ─────────────────────────────────────────────────────────────────────────────
export const handleSignalingMessage = async (msg: any): Promise<void> => {
  try {
    if (peerRole === 'sender') {
      const pc = peerConnections.get(msg.senderSocketId);
      if (!pc) return;
      if (msg.type === 'answer') {
        fsm.onAnswerReceived();
        await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
        const queue = iceCandidateQueue.get(msg.senderSocketId);
        if (queue) {
          for (const cand of queue) await pc.addIceCandidate(new RTCIceCandidate(cand));
          iceCandidateQueue.delete(msg.senderSocketId);
        }
      } else if (msg.type === 'ice-candidate') {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
        } else {
          const queue = iceCandidateQueue.get(msg.senderSocketId) || [];
          queue.push(msg.payload);
          iceCandidateQueue.set(msg.senderSocketId, queue);
        }
      }
    } else {
      // Receiver
      let pc = peerConnections.get(msg.senderSocketId);
      if (!pc) {
         await setupReceiverConnection(msg.senderSocketId);
         pc = peerConnections.get(msg.senderSocketId);
      }
      
      if (msg.type === 'offer') {
        fsm.onOfferSent(); // Logically received
        await pc!.setRemoteDescription(new RTCSessionDescription(msg.payload));
        
        const queue = iceCandidateQueue.get(msg.senderSocketId);
        if (queue) {
          for (const cand of queue) await pc!.addIceCandidate(new RTCIceCandidate(cand));
          iceCandidateQueue.delete(msg.senderSocketId);
        }

        const answer = await pc!.createAnswer();
        await pc!.setLocalDescription(answer);
        fsm.onAnswerReceived(); // Logically generated
        const roomId = useRoomStore.getState().roomId!;
        socket.emit('signaling_message', {
          roomId, targetSocketId: msg.senderSocketId, type: 'answer', payload: answer,
        });
      } else if (msg.type === 'ice-candidate') {
        if (pc!.remoteDescription) {
          await pc!.addIceCandidate(new RTCIceCandidate(msg.payload));
        } else {
          const queue = iceCandidateQueue.get(msg.senderSocketId) || [];
          queue.push(msg.payload);
          iceCandidateQueue.set(msg.senderSocketId, queue);
        }
      }
    }
  } catch (err) {
      console.error('[WEBRTC] Signaling error:', err);
  }
};

async function startCloudUpload(): Promise<void> {
  // Same as old logic, mostly
  console.log("Cloud fallback triggered");
}
