import { describe, expect, it, vi } from 'vitest';

import { TypedEmitter } from '../../src/shared/emitter';

interface Events {
  ping: void;
  value: number;
}

describe('TypedEmitter', () => {
  it('calls listeners with the payload and stops after unsubscribe', () => {
    const emitter = new TypedEmitter<Events>();
    const onValue = vi.fn();
    const onPing = vi.fn();
    const stop = emitter.on('value', onValue);
    emitter.on('ping', onPing);

    emitter.emit('value', 1);
    emitter.emit('ping');
    stop();
    emitter.emit('value', 2);

    expect(onValue.mock.calls).toEqual([[1]]);
    expect(onPing).toHaveBeenCalledTimes(1);
  });

  it('runs every listener even when one throws, then rethrows the first error', () => {
    const emitter = new TypedEmitter<Events>();
    const after = vi.fn();
    emitter.on('value', () => {
      throw new Error('first');
    });
    emitter.on('value', after);

    expect(() => {
      emitter.emit('value', 5);
    }).toThrow('first');
    expect(after).toHaveBeenCalledWith(5);
  });
});
