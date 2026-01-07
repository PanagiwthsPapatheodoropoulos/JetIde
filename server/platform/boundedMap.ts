/** Map with an upper size: the least recently used entry is evicted first. Drop-in for the "clear() when too big" caches. */
export class BoundedMap<K, V> extends Map<K, V> {
  constructor(private readonly max: number) { super(); }
  override set(k: K, v: V): this {
    if (super.has(k)) super.delete(k);
    super.set(k, v);
    while (this.size > this.max) super.delete(this.keys().next().value as K);
    return this;
  }
  override get(k: K): V | undefined {
    const v = super.get(k);
    if (v !== undefined) { super.delete(k); super.set(k, v); }
    return v;
  }
}
