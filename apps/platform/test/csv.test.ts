import { describe,expect,it } from 'vitest';
import { csvCell,csvImportedCell,parseCsv } from '../src/csv.ts';

describe('bounded school CSV records',()=>{
  it('reads BOM, CRLF, quoted commas, newlines, empty trailing fields and doubled quotes',()=>{
    expect(parseCsv('\uFEFFname,id\r\n"A, B","line\nnext"\r\n"a""b",\r\n')).toEqual([['name','id'],['A, B','line\nnext'],['a"b','']]);
    expect(parseCsv('""')).toEqual([]);expect(parseCsv('a,b\rc,d')).toEqual([['a','b'],['c','d']]);
  });
  it('rejects ambiguous quoting and collection, cell and byte overruns before returning rows',()=>{
    for(const value of ['"open','"end"suffix','a"b','a,'.repeat(8),'x'.repeat(2049),'a\n'.repeat(1002),'😀'.repeat(300000)])expect(()=>parseCsv(value)).toThrow();
  });
  it('neutralizes spreadsheet formulas while preserving exact identifiers on a round trip',()=>{
    for(const value of ['plain','=2+2',' +SUM(A1)','\t@cmd','-10',"'literal","'=literal",'a,"b"']){
      const exported=csvCell(value),parsed=parseCsv(exported);expect(csvImportedCell(parsed[0]![0]!)).toBe(value);
      if(/^[\s]*[=+@-]/.test(value))expect(parsed[0]![0]![0]).toBe("'");
    }
  });
});
