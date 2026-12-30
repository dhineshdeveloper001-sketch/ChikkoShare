import { useTransferStore } from '../store/transferStore';
import { useRoomStore } from '../store/roomStore';
import { fsm } from './stateMachine';
import { socket } from './socket';
import { uploadFileToCloud, downloadFileFromCloud } from './cloudTransfer';
import toast from 'react-hot-toast';
import type { FileEntry } from '../../../shared/types';

// Stable 64KB chunk across all platforms for maximum UDP packet delivery reliability
const getMaxChunk = (): number => {
  return 64 * 1024;
};

class TransferEngine {
  private dataChannels = new Map<string, RTCDataChannel>();
  private _isPaused = false;
  private _isCancelled = false;
  
  public addDataChannel(socketId: string, dc: RTCDataChannel) {
    this.dataChannels.set(socketId, dc);
    dc.bufferedAmountLowThreshold = 512 * 1024;
  }
  
  public removeDataChannel(socketId: string) {
    this.dataChannels.delete(socketId);
  }

  public pause() {
    this._isPaused = true;
    useTransferStore.getState().setPaused(true);
  }
  
  public resume() {
    this._isPaused = false;
    useTransferStore.getState().setPaused(false);
  }
  
  public cancel() {
    this._isCancelled = true;
    useTransferStore.getState().cancel();
  }

  public async startWebRTCTransfer() {
    this._isCancelled = false;
    const rawFiles = useTransferStore.getState().rawFiles;
    const fileEntries = useTransferStore.getState().files;
    
    if (rawFiles.length === 0 || this.dataChannels.size === 0) return;

    useTransferStore.getState().setOverallStatus('transferring');
    fsm.onTransferStarted();

    for (let i = 0; i < rawFiles.length; i++) {
      if (this._isCancelled) break;
      const file = rawFiles[i];
      const entry = fileEntries[i];
      
      useTransferStore.getState().setFileStatus(i, 'transferring');
      await this.sendFileToPeers(file, entry, i);
    }

    if (!this._isCancelled) {
      useTransferStore.getState().setOverallStatus('completed');
      fsm.onTransferCompleted();
    }
  }

  private async sendFileToPeers(file: File, entry: FileEntry, fileIndex: number): Promise<void> {
    return new Promise(async (resolve) => {
      // 1. Send Metadata to all receivers
      for (const [socketId, dc] of Array.from(this.dataChannels.entries())) {
         if (dc.readyState === 'open') {
           dc.send(JSON.stringify({
             type: 'metadata',
             name: entry.name,
             relativePath: entry.relativePath,
             size: entry.size,
             fileType: entry.type,
             fileIndex
           }));
         }
      }

      fsm.onMetadataSent();
      // Assume immediate ACK for simplicity in multi-receiver, 
      // or implement robust sync_offset wait for each receiver.
      fsm.onMetadataACK(); 

      // 2. Shared Chunk Buffer
      let offset = 0;
      let chunkSize = getMaxChunk();
      const HIGH_WATER = 2 * 1024 * 1024;
      
      const readSlice = (o: number, sz: number): Promise<ArrayBuffer> =>
        new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = (e) => res(e.target!.result as ArrayBuffer);
          reader.onerror = rej;
          reader.readAsArrayBuffer(file.slice(o, o + sz));
        });

      let prefetched: Promise<ArrayBuffer> | null = readSlice(offset, Math.min(chunkSize, file.size - offset));
      
      while (offset < file.size) {
        if (this._isCancelled) { resolve(); return; }

        if (this._isPaused) {
          useTransferStore.getState().setFileStatus(fileIndex, 'paused');
          await new Promise(r => setTimeout(r, 200));
          continue;
        }

        useTransferStore.getState().setFileStatus(fileIndex, 'transferring');

        // Check if ANY channel is backpressured
        let hasBackpressure = false;
        for (const dc of Array.from(this.dataChannels.values())) {
           if (dc.readyState === 'open' && dc.bufferedAmount > HIGH_WATER) {
             hasBackpressure = true;
             break;
           }
        }
        
        if (hasBackpressure) {
          // Wait for a bit (in a real FSM we'd rely entirely on bufferedamountlow)
          await new Promise(r => setTimeout(r, 50));
          continue;
        }

        try {
          if (!prefetched) prefetched = readSlice(offset, Math.min(chunkSize, file.size - offset));
          const chunk = await prefetched;
          
          for (const [socketId, dc] of Array.from(this.dataChannels.entries())) {
             if (dc.readyState === 'open') {
                dc.send(chunk);
                // Also update per-receiver progress here, simplified
                useTransferStore.getState().updateReceiverProgress(socketId, chunk.byteLength, 0); 
             }
          }
          
          offset += chunk.byteLength;
          prefetched = offset < file.size
              ? readSlice(offset, Math.min(chunkSize, file.size - offset))
              : null;
              
          // Throttle UI update (250ms)
          // Simplified here, use real throttle logic
          useTransferStore.getState().updateFileProgress(fileIndex, chunk.byteLength, 0);
          
        } catch (e) {
           console.error('[Engine] Read error', e);
        }
      }

      // EOF
      for (const dc of Array.from(this.dataChannels.values())) {
         if (dc.readyState === 'open') {
            dc.send(JSON.stringify({
              type: 'eof',
              hash: 'dummy_hash_for_now', // Implement worker hash here
              fileSize: file.size,
              fileIndex
            }));
         }
      }
      
      useTransferStore.getState().setFileStatus(fileIndex, 'completed');
      resolve();
    });
  }
}

export const transferEngine = new TransferEngine();
