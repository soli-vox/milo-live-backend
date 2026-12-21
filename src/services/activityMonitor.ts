import { Server } from 'socket.io';

export type MonitorCategory =
  | 'GIFT'
  | 'BET'
  | 'WIN'
  | 'ROOM'
  | 'CALL'
  | 'SHOP'
  | 'ADMIN';

export interface MonitorEvent {
  seq: number;
  timestamp: number;
  category: MonitorCategory;
  miloId: string;
  playerName: string;
  broad: string;
  action: string;
  spentCoins: number;
  hasReturn: boolean;
  returnCoins: number;
  returnLabel: string;
  beansDelta: number;
}

export class ActivityMonitorHub {
  private readonly buffer: MonitorEvent[] = [];
  private readonly maxSize = 300;
  private seq = 1;
  private io: Server | null = null;

  public attachIo(io: Server): void {
    this.io = io;
  }

  public record(input: Omit<MonitorEvent, 'seq' | 'timestamp'>): MonitorEvent {
    const event: MonitorEvent = {
      seq: this.seq++,
      timestamp: Date.now(),
      ...input,
    };
    this.buffer.push(event);
    if (this.buffer.length > this.maxSize) {
      this.buffer.shift();
    }
    this.io?.to('admin:monitor').emit('monitor:event', event);
    return event;
  }

  public getRecent(limit = 150): MonitorEvent[] {
    return this.buffer.slice(-Math.max(1, Math.min(this.maxSize, limit)));
  }
}
