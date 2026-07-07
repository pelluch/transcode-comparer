import { EventEmitter } from 'node:events';
import type { SseEvent } from '@tc/shared';

/**
 * Global event bus: everything the UI needs to observe flows through here
 * and out over the single /api/events SSE channel (single-user tool).
 */
class Bus extends EventEmitter {
  publish(evt: SseEvent) {
    this.emit('event', evt);
  }
}

export const bus = new Bus();
bus.setMaxListeners(50);
