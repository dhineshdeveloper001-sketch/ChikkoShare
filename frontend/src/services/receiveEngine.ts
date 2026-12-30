import { useTransferStore } from '../store/transferStore';
import { fsm } from './stateMachine';
import toast from 'react-hot-toast';

class ReceiveEngine {
  private fileBuffer: ArrayBuffer[] = [];
  private receivedBytes = 0;
  private currentMetadata: any = null;
  private currentFileIndex = 0;
  private startTime = 0;

  public handleIncomingData = (event: MessageEvent) => {
    if (typeof event.data === 'string') {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'init_batch') {
          useTransferStore.getState().setFiles(msg.files);
          useTransferStore.getState().setOverallStatus('transferring');
        } else if (msg.type === 'metadata') {
          this.currentMetadata = msg;
          this.currentFileIndex = msg.fileIndex;
          this.fileBuffer = [];
          this.receivedBytes = 0;
          this.startTime = performance.now();
          useTransferStore.getState().setFileStatus(msg.fileIndex, 'transferring');
        } else if (msg.type === 'eof') {
          this.saveFile();
        }
      } catch (err) {
        console.error('[ReceiveEngine] Error parsing message', err);
      }
    } else if (event.data instanceof ArrayBuffer) {
      this.fileBuffer.push(event.data);
      this.receivedBytes += event.data.byteLength;
      
      const elapsed = (performance.now() - this.startTime) / 1000;
      const speed = elapsed > 0 ? this.receivedBytes / elapsed : 0;
      
      // Note: Throttling logic would normally be used here to avoid too many React updates
      useTransferStore.getState().updateFileProgress(this.currentFileIndex, event.data.byteLength, speed);
    }
  };

  private saveFile() {
    if (!this.currentMetadata) return;
    
    const blob = new Blob(this.fileBuffer, { type: this.currentMetadata.fileType });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement('a');
    a.href = url;
    a.download = this.currentMetadata.name;
    document.body.appendChild(a);
    a.click();
    
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
    
    useTransferStore.getState().setFileStatus(this.currentFileIndex, 'completed');
    
    const store = useTransferStore.getState();
    if (this.currentFileIndex === store.files.length - 1) {
      store.setOverallStatus('completed');
      fsm.onTransferCompleted();
    }
    
    this.fileBuffer = [];
    this.currentMetadata = null;
  }
}

export const receiveEngine = new ReceiveEngine();
export const handleIncomingData = receiveEngine.handleIncomingData.bind(receiveEngine);
