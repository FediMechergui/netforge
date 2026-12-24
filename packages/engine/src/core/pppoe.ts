/** Ethernet payload limits and discovery codes from RFC 2516 §§4–7. */
export const PPPOE_DISCOVERY = 0x8863;
export const PPPOE_SESSION = 0x8864;
export const PPPOE_HEADER = 6;
export const PPPOE_MTU = 1500 - PPPOE_HEADER - 2;
export const PPPOE_PADI_MAX = 1484;
export const PPPOE_CODE = Object.freeze({PADI: 0x09, PADO: 0x07, PADR: 0x19, PADS: 0x65, PADT: 0xa7});
const names = new Map<number, string>(Object.entries(PPPOE_CODE).map(([name, code]) => [code, name]));
export const pppoeCodeName = (code: number) => names.get(code);
