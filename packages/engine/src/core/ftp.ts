/** RFC 959 control records for the simulated IPv4 passive FTP service.
 * TCP delivers arbitrary chunks. Only a complete CRLF-terminated line can change a session.
 * Data connections transfer bytes separately and never go through the command parser.
 */
export const FTP_CONTROL_PORT = 21;
export const FTP_LINE_BYTES = 512;
export const FTP_PASSIVE_FIRST = 50000;
export const FTP_PASSIVE_COUNT = 16;
export const FTP_CONTROL_LIMIT = 16;

export type FtpRecord = { command: string; argument: string } | { code: number; message: string };

export function parseFtpLine(line: string): FtpRecord | undefined {
  if (!line || line.length > FTP_LINE_BYTES - 2 || /[^ -~]/.test(line)) return undefined;
  const firstSpace = line.indexOf(' ');
  const verb = firstSpace < 0 ? line : line.slice(0, firstSpace);
  const argument = firstSpace < 0 ? '' : line.slice(firstSpace + 1);
  if (/^[1-5][0-9]{2}$/.test(verb)) return {code: Number(verb), message: argument};
  if (/^[a-zA-Z]{3,4}$/.test(verb)) return {command: verb.toUpperCase(), argument};
  return undefined;
}

export function ftpBytes(record: FtpRecord): Uint8Array {
  const line = 'code' in record
    ? record.code + ' ' + record.message
    : record.command + (record.argument ? ' ' + record.argument : '');
  const check = parseFtpLine(line);
  if (!check || ('code' in record
    ? !('code' in check) || check.code !== record.code
    : !('command' in check) || check.command !== record.command.toUpperCase())) {
    throw new Error('Invalid simulated FTP control line.');
  }
  return new TextEncoder().encode(line + '\r\n');
}

/** Per-socket buffer with a fixed bound, independent of TCP segment size. */
export class FtpLines {
  private pending = '';
  private cr = false;

  read(bytes: Uint8Array): {records: FtpRecord[]; invalid: boolean} {
    const records: FtpRecord[] = [];
    for (const byte of bytes) {
      if (this.cr) {
        const record = parseFtpLine(this.pending);
        this.pending = '';
        this.cr = false;
        if (byte !== 10 || !record || records.length >= 32) return {records, invalid: true};
        records.push(record);
      } else if (byte === 13) {
        this.cr = true;
      } else if (byte < 32 || byte > 126 || this.pending.length >= FTP_LINE_BYTES - 2) {
        this.pending = '';
        return {records, invalid: true};
      } else {
        this.pending += String.fromCharCode(byte);
      }
    }
    return {records, invalid: false};
  }

  get partial(): boolean { return this.cr || this.pending.length > 0; }
}

/** The simulated client opens a data connection only to its control peer. */
export function passivePort(message: string, peer: string): number | undefined {
  const match = /\((\d{1,3}(?:,\d{1,3}){5})\)\.?$/.exec(message);
  if (!match) return undefined;
  const numbers = match[1]!.split(',').map(Number);
  if (numbers.some(n => n > 255) || numbers.slice(0, 4).join('.') !== peer) return undefined;
  const port = numbers[4]! * 256 + numbers[5]!;
  return port >= 1024 ? port : undefined;
}

export function passiveReply(address: string, port: number): FtpRecord {
  const message = 'Entering Passive Mode (' + address.replaceAll('.', ',') + ',' + (port >> 8) + ',' + (port & 255) + ').';
  if (passivePort(message, address) !== port) throw new Error('Invalid simulated FTP data listener.');
  return {code: 227, message};
}
