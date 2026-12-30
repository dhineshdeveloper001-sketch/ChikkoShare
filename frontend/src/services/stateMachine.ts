import { useRoomStore } from '../store/roomStore';
import { useTransferStore } from '../store/transferStore';
import type { FSMState } from '../../../shared/types';
import toast from 'react-hot-toast';

class StateMachine {
  private currentState: FSMState = 'Idle';
  private debug = import.meta.env.DEV || (window as any).DEBUG_CHIKKO;

  private log(message: string, ...args: any[]) {
    if (this.debug) {
      console.log(`[FSM] ${message}`, ...args);
    }
  }

  public getState(): FSMState {
    return this.currentState;
  }

  public transitionTo(newState: FSMState) {
    if (this.currentState === newState) return;
    
    this.log(`Transition: ${this.currentState} -> ${newState}`);
    this.currentState = newState;
    useRoomStore.getState().setFsmState(newState);
  }

  // --- Strict Transitions ---
  
  public onRoomCreated() {
    if (this.currentState === 'Idle') {
      this.transitionTo('Room Created');
    }
  }

  public onReceiverJoined(socketId: string) {
    if (this.currentState === 'Room Created' || this.currentState === 'Idle' || this.currentState === 'Disconnected') {
      this.transitionTo('Receiver Joined');
      // In this refactored version, we transition immediately to Approved (or later add actual approval UI)
      this.onApproved();
    }
  }

  public onApproved() {
    if (this.currentState === 'Receiver Joined') {
      this.transitionTo('Approved');
    }
  }

  public onOfferSent() {
    if (this.currentState === 'Approved') {
      this.transitionTo('Offer Sent');
    }
  }

  public onAnswerReceived() {
    if (this.currentState === 'Offer Sent' || this.currentState === 'Approved' || this.currentState === 'Offer Sent' /* Receiver edge cases */) {
      this.transitionTo('Answer Received');
    }
  }

  public onICEConnected() {
    this.transitionTo('ICE Connected');
  }

  public onPeerConnected() {
    if (this.currentState === 'ICE Connected' || this.currentState === 'Answer Received') {
      this.transitionTo('Peer Connected');
    }
  }

  public onDataChannelOpen() {
    if (this.currentState === 'Peer Connected') {
      this.transitionTo('DataChannel Open');
    }
  }

  public onMetadataSent() {
    if (this.currentState === 'DataChannel Open') {
      this.transitionTo('Metadata Sent');
    }
  }

  public onMetadataACK() {
    if (this.currentState === 'Metadata Sent') {
      this.transitionTo('Metadata ACK');
      this.transitionTo('Ready');
    }
  }
  
  public onReady() {
    if (this.currentState === 'DataChannel Open' || this.currentState === 'Metadata ACK') {
      this.transitionTo('Ready');
    }
  }

  public onTransferStarted() {
    if (this.currentState === 'Ready') {
      this.transitionTo('Transfer Started');
      this.transitionTo('Transferring');
    }
  }

  public onTransferCompleted() {
    if (this.currentState === 'Transferring') {
      this.transitionTo('Completed');
    }
  }

  public onVerified() {
    if (this.currentState === 'Completed') {
      this.transitionTo('Verified');
    }
  }

  public onDisconnected() {
    this.transitionTo('Disconnected');
  }

  public reset() {
    this.transitionTo('Idle');
  }
}

export const fsm = new StateMachine();
