/** Read key chain sections without exposing decoded secrets in public table rows. */
import type { ConfigNode } from '../contracts/config.js';
import { HMAC_ALGORITHMS, parseKeyLifetime, validChainName, type KeyAlgorithm, type KeyChains, type KeyLifetime, type RoutingKey } from '../core/key-chain.js';
import { decodeReversibleSecret, isTaggedSecret } from './secrets.js';

function readKey(node: ConfigNode): RoutingKey | undefined {
  const id = node.args[0] ?? '';
  if (node.key !== 'key' || node.args.length !== 1 || !/^[1-9]\d{0,2}$/.test(id) || +id > 255) return undefined;
  const key: { id: number; secret?: string; algorithm?: KeyAlgorithm; accept?: KeyLifetime; send?: KeyLifetime; invalid?: true } = { id: Number(id) };
  for (const child of node.children) {
    const value = child.args.join(' ');
    if (child.key === 'key-string') {
      const secret = isTaggedSecret(value) ? decodeReversibleSecret(value) : value;
      if (secret) key.secret = secret;
      else key.invalid = true;
    } else if (child.key === 'cryptographic-algorithm') {
      const algorithm = HMAC_ALGORITHMS.find(a => a === value.toLowerCase());
      if (algorithm) key.algorithm = algorithm;
      else key.invalid = true;
    } else if (child.key === 'send-lifetime' || child.key === 'accept-lifetime') {
      const lifetime = parseKeyLifetime(value);
      if (lifetime) key[child.key === 'send-lifetime' ? 'send' : 'accept'] = lifetime;
      else key.invalid = true;
    }
  }
  return key;
}

export function readKeyChains(root: ConfigNode): KeyChains {
  const out = new Map<string, RoutingKey[]>();
  for (const node of root.children) {
    const [kind, name] = node.args;
    if (node.key !== 'key' || kind !== 'chain' || !name || !validChainName(name)) continue;
    const keys = new Map<number, RoutingKey>();
    for (const entry of node.children) {
      const key = readKey(entry);
      if (key) keys.set(key.id, key);
    }
    out.set(name, [...keys.values()].sort((a, b) => a.id - b.id));
  }
  return out;
}
