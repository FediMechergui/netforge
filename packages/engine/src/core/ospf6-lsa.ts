/** OSPFv3 LSA content. Kept separate from the v2 body; only identity and aging belong to the shared engine. */
import type { Ipv6Address } from '../contracts/addr.js';
import type { Ospf6LsaRow } from '../contracts/tables.js';
import type { OspfDbRow, OspfLsaIdentity, OspfLsaWireHeader } from './ospf-types.js';

export interface Ospf6LsaBody extends OspfLsaIdentity {
  readonly options: number;
  /** Received body retained verbatim for flooding, including reserved bits and unknown link kinds. */
  readonly wireBody?: Uint8Array;
  readonly flags?: { readonly b: boolean; readonly e: boolean; readonly v: boolean };
  readonly links?: Ospf6LsaRow['links'];
  readonly attached?: readonly string[];
  readonly priority?: number;
  readonly linkLocal?: Ipv6Address;
  readonly prefixes?: Ospf6LsaRow['prefixes'];
  readonly ref?: Ospf6LsaRow['ref'];
  readonly metric?: number;
  readonly destRouterId?: string;
  readonly external?: { readonly e2: boolean; readonly forward?: Ipv6Address; readonly tag?: number; readonly ref?: { readonly lsType: number; readonly lsId: string } };
}

export type Ospf6DbRow = OspfDbRow<Ospf6LsaBody>;
export type Ospf6LsaWire = Ospf6LsaBody & OspfLsaWireHeader;
