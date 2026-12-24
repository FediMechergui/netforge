import type { Codec, DecodedLayer, FieldValue } from '../../contracts/pdu.js';
import { FtpLines, ftpBytes } from '../../core/ftp.js';

/** The packet view identifies the first complete control record in this TCP segment.
 * FTP has no transport encryption. PASS stays in the actual simulated bytes but is
 * omitted from field summaries, exports of decoded fields and the event list.
 */
function decode(bytes: Uint8Array, offset: number, length: number): DecodedLayer {
  const size = Math.max(0, Math.min(length, bytes.length - offset));
  const stream = new FtpLines();
  const {records, invalid} = stream.read(bytes.subarray(offset, offset + size));
  const layer: DecodedLayer = {fields: {}, fieldRanges: {}, headerLength: size, length: size};
  if (invalid) layer.error = 'invalid FTP control record';
  else if (!records.length || stream.partial || size < length) layer.error = 'partial';
  const first = records[0];
  if (!first) return layer;
  if ('code' in first) {
    layer.fields = {code: first.code, message: first.message};
    layer.fieldRanges.code = [offset, 3];
    if (first.message) layer.fieldRanges.message = [offset + 4, first.message.length];
  } else {
    layer.fields.command = first.command;
    layer.fieldRanges.command = [offset, first.command.length];
    if (first.argument && first.command !== 'PASS') {
      layer.fields.argument = first.argument;
      layer.fieldRanges.argument = [offset + first.command.length + 1, first.argument.length];
    }
  }
  return layer;
}

function encode(fields: Record<string, FieldValue>, payload: Uint8Array): Uint8Array {
  if (payload.length) throw new Error('FTP uses a separate connection for file contents.');
  if (typeof fields.command === 'string' && fields.code === undefined && fields.message === undefined
    && (fields.argument === undefined || typeof fields.argument === 'string')) {
    return ftpBytes({command: fields.command, argument: fields.argument ?? ''});
  }
  if (typeof fields.code === 'number' && fields.command === undefined && fields.argument === undefined
    && (fields.message === undefined || typeof fields.message === 'string')) {
    return ftpBytes({code: fields.code, message: fields.message ?? ''});
  }
  throw new Error('Provide one FTP command or one reply code.');
}

export const ftpCodec: Codec = {
  proto: 'ftp', defaults: Object.freeze({}), decode, encode,
  summarize(fields) {
    if (typeof fields.code === 'number') return ('FTP ' + fields.code + ' ' + (fields.message ?? '')).trimEnd().slice(0, 90);
    if (typeof fields.command !== 'string') return 'FTP control segment';
    const command = fields.command.toUpperCase();
    return ('FTP ' + command + (command === 'PASS' ? '' : ' ' + (fields.argument ?? ''))).trimEnd().slice(0, 90);
  },
};
