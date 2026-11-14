// Changes the server announces on /api/events. The shell owns the stream and passes every event on; panels that keep
// data of their own (listening notes, the critic) subscribe here and fetch what changed. After a lost connection the
// shell sends { type: 'reconnected' }, since events may have been missed meanwhile.
export interface ServerEvent { type: string; projectId?: string; assetId?: string }
type Listener = (event: ServerEvent) => void;

const listeners = new Set<Listener>();

export const serverEvents = {
  subscribe(listener: Listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  emit(event: ServerEvent) { for (const listener of listeners) listener(event); },
};
