import type { SshCardNetwork, SshHostDevice } from '../../shared/types';

export const CARD_NETWORKS = [
  { id: 'oray', name: 'Oray', client: 'Oray’s 蒲公英 client' },
  { id: 'starvpn', name: 'StarVPN', client: 'the 星空组网 client' },
] as const;

export type CardNetworkId = (typeof CARD_NETWORKS)[number]['id'];

export interface CardNetworkHere {
  id: CardNetworkId;
  name: string;
  client: string;
  there: boolean;
  on: boolean;
  address: string;
  network: string;
  me: string;
  peers: SshHostDevice[] | null;
}

export function cardNetworksHere(read: Partial<Record<CardNetworkId, SshCardNetwork>> | null | undefined): CardNetworkHere[] {
  return CARD_NETWORKS.map((kind) => {
    const one = read?.[kind.id];
    const on = !!one?.running;
    return {
      ...kind, there: !!one?.installed, on, address: on ? one?.address ?? '' : '', network: on ? one?.network ?? '' : '',
      me: on ? one?.name ?? '' : '', peers: on && Array.isArray(one?.peers) ? one.peers : null,
    };
  });
}

export function devicesCounted(count: number): string { return `${count} ${count === 1 ? 'device' : 'devices'}`; }

export function listed(parts: string[], last = 'and'): string {
  if (parts.length < 3) return parts.join(` ${last} `);
  return `${parts.slice(0, -1).join(', ')} ${last} ${parts[parts.length - 1]}`;
}

export function addressNear(address: string): string {
  const parts = address.split('.');
  if (parts.length !== 4) return '';
  return [...parts.slice(0, 3), parts[3] === '20' ? '21' : '20'].join('.');
}
