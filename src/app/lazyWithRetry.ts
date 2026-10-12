import React from 'react';

export function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return React.lazy(async () => {
    try {
      return await factory();
    } catch (err: any) {
      const isChunkError = /dynamically imported module|Importing a module script failed/i.test(err?.message || '');
      if (isChunkError && !sessionStorage.getItem('jetide_chunk_reloaded')) {
        sessionStorage.setItem('jetide_chunk_reloaded', '1');
        window.dispatchEvent(new CustomEvent('jetide:flush-autosave'));
        window.location.reload();
        return new Promise<{ default: T }>(() => {});
      }
      throw err;
    }
  });
}
