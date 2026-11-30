import { ApiError } from './errors.ts';

const invalid=()=>new ApiError(400,'csv_format','Use a valid UTF-8 CSV file with at most 1,000 members and 2,048 characters per cell.');
/** Bounded RFC 4180 reader. Quoted commas, newlines and doubled quotes remain literal. */
export function parseCsv(input:string):string[][]{
  if(Buffer.byteLength(input,'utf8')>1024*1024)throw invalid();
  const text=input.replace(/^\uFEFF/,''),rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
  function field(){if(row.length>=8)throw invalid();row.push(cell);cell='';closed=false;}
  function record(){field();if(row.length!==1||row[0]!==''){if(rows.length>=1001)throw invalid();rows.push(row);}row=[];}
  for(let i=0;i<text.length;i++){
    const c=text[i]!;
    if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
    else if(c===',')field();
    else if(c==='\r'||c==='\n'){record();if(c==='\r'&&text[i+1]==='\n')i++;}
    else if(c==='"'&&!cell&&!closed)quoted=true;
    else{if(closed||c==='"')throw invalid();cell+=c;}
    if(cell.length>2048)throw invalid();
  }
  if(quoted)throw invalid();if(cell||closed||row.length)record();return rows;
}
/** Prefix formulas and literal leading apostrophes, with an unambiguous import inverse. */
export function csvCell(value:string):string{
  const safe=/^'|^[\s\x00-\x1f]*[=+@-]/.test(value)?"'"+value:value;
  return '"'+safe.replaceAll('"','""')+'"';
}
export function csvImportedCell(value:string):string{
  return value.startsWith("'")&&(/^'|^[\s\x00-\x1f]*[=+@-]/.test(value.slice(1)))?value.slice(1):value;
}
