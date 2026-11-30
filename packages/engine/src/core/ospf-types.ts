/** Family-neutral LSA identity and installation metadata shared by the v2 and v3 adjacency engines. */
import type { SimTime } from '../contracts/time.js';

export interface OspfLsaIdentity {
  readonly type: number;
  /** A 32-bit identifier, represented as dotted u32 for the packet codecs; it is not an IPv6 address. */
  readonly lsid: string;
  readonly advRouter: string;
}

export interface OspfLsaWireHeader extends OspfLsaIdentity {
  readonly seq: number;
  readonly age: number;
  readonly checksum: number;
  readonly length: number;
  readonly checksumValid?: boolean;
}

export interface OspfLsaInstalled {
  key: string;
  scope: string;
  seq: number;
  ageAtInstall: number;
  installedAt: SimTime;
  checksum: number;
  length: number;
  self: boolean;
  updatedAt: SimTime;
  maxAge?: true;
}

export type OspfDbRow<B extends OspfLsaIdentity> = B & OspfLsaInstalled;
