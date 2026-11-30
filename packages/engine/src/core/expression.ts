/** Deterministic, read-only JavaScript expressions. This interpreter never compiles or executes host code. */
type Token={text:string;at:number;literal?:unknown;kind:'name'|'literal'|'symbol'|'end'};
type Node=
  | {kind:'literal';value:unknown}
  | {kind:'name';name:string}
  | {kind:'array';values:Node[]}
  | {kind:'unary';op:string;value:Node}
  | {kind:'binary';op:string;left:Node;right:Node}
  | {kind:'conditional';test:Node;yes:Node;no:Node}
  | {kind:'member';object:Node;key:Node}
  | {kind:'call';callee:Node;args:Node[]}
  | {kind:'lambda';parameters:string[];body:Node};

const forbidden=new Set(['__proto__','prototype','constructor','eval','Function','globalThis','window','document','process','require','import','new','this','super','class','function','async','await','yield','delete','while','for','do','try','throw']);
const roots=new Set(['devices','links','now','device','endpoint','range','config','table','Math','Number','String','Boolean','undefined']);
const helpers=new Set(['device','endpoint','range','config','table','Number','String','Boolean']);
const math=new Set(['abs','floor','ceil','round','min','max','sqrt','trunc']);
const precedence:Record<string,number>={'??':1,'||':2,'&&':3,'===':4,'!==':4,'<':5,'<=':5,'>':5,'>=':5,'+':6,'-':6,'*':7,'/':7,'%':7};
function fail(message:string):never{throw new Error('Expression: '+message);}
export class ExpressionLimitError extends Error {constructor(message:string){super('Expression: '+message);this.name='ExpressionLimitError';}}
function safeName(name:string):string{if(forbidden.has(name))fail('this name or property is unavailable: '+name);return name;}

function tokenize(source:string):Token[]{
  if(!source.trim()||source.length>8192)fail('use between 1 and 8,192 characters.');
  const tokens:Token[]=[];let i=0;
  while(i<source.length){
    if(tokens.length>=2048)fail('too many tokens.');
    if(/\s/.test(source[i]!)){i++;continue;}
    const at=i,c=source[i]!;
    if(c==='"'||c==="'"){
      const quote=c;let value='',closed=false;i++;
      while(i<source.length){
        const char=source[i++]!;if(char===quote){closed=true;break;}
        if(char==='\n'||char==='\r')fail('quoted strings cannot contain an unescaped line break.');
        if(char!=='\\'){value+=char;continue;}
        const escape=source[i++]!,simple:Record<string,string>={n:'\n',r:'\r',t:'\t',b:'\b',f:'\f','\\':'\\',"'":"'",'"':'"','/':'/'};
        if(escape==='u'){const code=source.slice(i,i+4);if(!/^[0-9a-f]{4}$/i.test(code))fail('invalid Unicode escape.');value+=String.fromCharCode(parseInt(code,16));i+=4;}
        else if(Object.hasOwn(simple,escape))value+=simple[escape];else fail('unsupported string escape.');
      }
      if(!closed)fail('unterminated string.');tokens.push({kind:'literal',text:source.slice(at,i),literal:value,at});continue;
    }
    const number=/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i));
    if(number){i+=number[0].length;const value=Number(number[0]);if(!Number.isFinite(value))fail('numbers must be finite.');tokens.push({kind:'literal',text:number[0],literal:value,at});continue;}
    const name=/^[A-Za-z_$][\w$]*/.exec(source.slice(i));
    if(name){i+=name[0].length;safeName(name[0]);const literal=name[0]==='true'?true:name[0]==='false'?false:name[0]==='null'?null:undefined;tokens.push(literal!==undefined||name[0]==='null'?{kind:'literal',text:name[0],literal,at}:{kind:'name',text:name[0],at});continue;}
    const op=/^(?:===|!==|=>|&&|\|\||\?\?|<=|>=|[()[\].,?:!+*/%<>-])/.exec(source.slice(i));
    if(!op)fail('unsupported syntax at character '+(i+1)+'.');i+=op[0].length;tokens.push({kind:'symbol',text:op[0],at});
  }
  tokens.push({kind:'end',text:'',at:source.length});return tokens;
}
function compile(source:string):Node{
  const tokens=tokenize(source);let offset=0,nodes=0,depth=0;
  const peek=()=>tokens[offset]!,take=()=>tokens[offset++]!;
  const accept=(text:string)=>{if(peek().text===text){take();return true;}return false;};
  const expect=(text:string)=>{if(!accept(text))fail('expected '+text+' at character '+(peek().at+1)+'.');};
  const node=(value:Node)=>{if(++nodes>1024)fail('too many expression nodes.');return value;};
  function expression(minimum=0):Node{
    if(++depth>32)fail('nesting exceeds 32 levels.');
    let left:Node;
    if(['!','+','-'].includes(peek().text)){const op=take().text;left=node({kind:'unary',op,value:expression(8)});}
    else if(peek().kind==='name'&&tokens[offset+1]?.text==='=>'){const name=take().text;take();left=node({kind:'lambda',parameters:[name],body:expression()});}
    else if(accept('(')){
      const saved=offset,parameters:string[]=[];
      while(peek().kind==='name'){parameters.push(take().text);if(!accept(','))break;}
      if(parameters.length&&accept(')')&&accept('=>')){
        if(parameters.length>2||new Set(parameters).size!==parameters.length)fail('callbacks take one or two distinct parameters.');
        left=node({kind:'lambda',parameters,body:expression()});
      }else{offset=saved;left=expression();expect(')');}
    }else if(accept('[')){
      const values:Node[]=[];if(!accept(']')){do{values.push(expression());}while(accept(','));expect(']');}left=node({kind:'array',values});
    }else if(peek().kind==='literal')left=node({kind:'literal',value:take().literal});
    else if(peek().kind==='name')left=node({kind:'name',name:take().text});
    else fail('expected a value at character '+(peek().at+1)+'.');
    while(true){
      if(accept('.')){const key=take();if(key.kind!=='name')fail('expected a property name.');left=node({kind:'member',object:left,key:node({kind:'literal',value:safeName(key.text)})});}
      else if(accept('[')){const key=expression();expect(']');left=node({kind:'member',object:left,key});}
      else if(accept('(')){const args:Node[]=[];if(!accept(')')){do{args.push(expression());if(args.length>16)fail('at most 16 arguments are allowed.');}while(accept(','));expect(')');}left=node({kind:'call',callee:left,args});}
      else break;
    }
    while(Object.hasOwn(precedence,peek().text)&&precedence[peek().text]!>=minimum){const op=take().text;left=node({kind:'binary',op,left,right:expression(precedence[op]!+1)});}
    if(minimum===0&&accept('?')){const yes=expression();expect(':');left=node({kind:'conditional',test:left,yes,no:expression()});}
    depth--;return left;
  }
  const result=expression();if(peek().kind!=='end')fail('unexpected syntax at character '+(peek().at+1)+'.');
  function inspect(value:Node,locals:ReadonlySet<string>,level:number):void{
    if(level>64)fail('expression tree exceeds 64 levels.');
    if(value.kind==='name'&&!locals.has(value.name)&&!roots.has(value.name))fail('unknown value '+value.name+'.');
    if(value.kind==='lambda'){if(value.parameters.some(name=>roots.has(name)))fail('callback parameters cannot replace documented helpers.');inspect(value.body,new Set([...locals,...value.parameters]),level+1);return;}
    if(value.kind==='call'){
      if(value.callee.kind==='name'&&!helpers.has(value.callee.name))fail('only documented read-only helpers may be called.');
      if(value.callee.kind!=='name'&&value.callee.kind!=='member')fail('only documented helpers and collection methods may be called.');
      const callee=value.callee;
      if(callee.kind==='member'&&callee.object.kind==='name'&&callee.object.name==='Math'&&(callee.key.kind!=='literal'||typeof callee.key.value!=='string'||!math.has(callee.key.value)))fail('unsupported Math function.');
    }
    for(const child of children(value))inspect(child,locals,level+1);
  }
  inspect(result,new Set(),0);return result;
}
function children(value:Node):Node[]{
  switch(value.kind){
    case 'array':return value.values;
    case 'unary':return [value.value];
    case 'binary':return [value.left,value.right];
    case 'conditional':return [value.test,value.yes,value.no];
    case 'member':return [value.object,value.key];
    case 'call':return [value.callee,...value.args];
    case 'lambda':return [value.body];
    default:return [];
  }
}
export function validateExpression(source:string):void{compile(source);}
/** Snapshot/table observations need recorded state; configuration-only predicates can grade a saved topology. */
export function expressionNeedsEvidence(source:string):boolean{
  const pending=[compile(source)];while(pending.length){const node=pending.pop()!;if(node.kind==='name'&&['devices','links','now','device','endpoint','range','table'].includes(node.name))return true;pending.push(...children(node));}return false;
}
export interface ExpressionContext {
  readonly devices:readonly unknown[];
  readonly links:readonly unknown[];
  readonly now:number;
  readonly device:(name:string)=>unknown;
  readonly endpoint?:(name:string)=>unknown;
  /** Range evidence visible to the assigned learner. */
  readonly range?:()=>unknown;
  readonly config:(name:string,path:string)=>readonly string[];
  readonly table:(name:string,table:string)=>readonly unknown[];
}
export function evaluateExpression(source:string,context:ExpressionContext):boolean{
  const root=compile(source);let budget=50_000,helperCalls=0;
  function charge(n=1){budget-=n;if(budget<0)throw new ExpressionLimitError('evaluation exceeded its operation budget.');}
  function numeric(value:unknown):number{if(typeof value!=='number'||!Number.isFinite(value))fail('a finite number is required.');return value;}
  function string(value:unknown):string{if(typeof value!=='string'||value.length>16384)fail('a bounded string is required.');return value;}
  function property(value:unknown,key:unknown):unknown{
    if(typeof key!=='string'&&typeof key!=='number')fail('property keys must be strings or numbers.');const name=safeName(String(key));
    if(value===null||value===undefined)fail('cannot read a property of an absent value.');
    if(typeof value==='string'){charge(value.length/128);return name==='length'?value.length:/^(0|[1-9]\d*)$/.test(name)?value[Number(name)]:undefined;}
    if(typeof value!=='object')return undefined;
    const descriptor=Object.getOwnPropertyDescriptor(value,name);if(descriptor&&!('value' in descriptor))fail('accessors are unavailable.');return descriptor?.value;
  }
  function evaluate(value:Node,locals:ReadonlyMap<string,unknown>):unknown{
    charge();
    switch(value.kind){
      case 'literal':return value.value;
      case 'name':if(locals.has(value.name))return locals.get(value.name);if(value.name==='undefined')return undefined;if(value.name==='now'||value.name==='devices'||value.name==='links')return context[value.name];return fail('helper names must be called.');
      case 'array':return value.values.map(item=>evaluate(item,locals));
      case 'lambda':return fail('callbacks are only valid inside collection methods.');
      case 'member':return property(evaluate(value.object,locals),evaluate(value.key,locals));
      case 'unary':{const input=evaluate(value.value,locals);return value.op==='!'?!input:value.op==='-'?-numeric(input):numeric(input);}
      case 'conditional':return evaluate(evaluate(value.test,locals)?value.yes:value.no,locals);
      case 'binary':{
        const a=evaluate(value.left,locals);
        if(value.op==='&&')return a?evaluate(value.right,locals):a;if(value.op==='||')return a?a:evaluate(value.right,locals);if(value.op==='??')return a===null||a===undefined?evaluate(value.right,locals):a;
        const b=evaluate(value.right,locals);
        if(value.op==='===')return a===b;if(value.op==='!==')return a!==b;
        if(['<','<=','>','>='].includes(value.op)){
          if(!(typeof a==='number'&&typeof b==='number'||typeof a==='string'&&typeof b==='string'))fail('compare two numbers or two strings.');
          return value.op==='<'?a<b:value.op==='<='?a<=b:value.op==='>'?a>b:a>=b;
        }
        if(value.op==='+'&&typeof a==='string'&&typeof b==='string')return string(a+b);
        const x=numeric(a),y=numeric(b),result=value.op==='+'?x+y:value.op==='-'?x-y:value.op==='*'?x*y:value.op==='/'?x/y:x%y;return numeric(result);
      }
      case 'call':{
        const callee=value.callee;
        if(callee.kind==='name'){
          const args=value.args.map(arg=>evaluate(arg,locals));
          if(callee.name==='Number'||callee.name==='String'||callee.name==='Boolean'){
            if(args.length!==1||args[0]!==null&&typeof args[0]==='object')fail('conversion needs one primitive value.');
            return callee.name==='Number'?numeric(Number(args[0])):callee.name==='String'?string(String(args[0])):Boolean(args[0]);
          }
          if(++helperCalls>128)throw new ExpressionLimitError('evaluation exceeded 128 state reads.');
          if(callee.name==='range'){
            if(args.length!==0 || !context.range) return fail('range() requires a range context and takes no arguments.');
            return context.range();
          }
          const count=['device','endpoint'].includes(callee.name)?1:2;if(args.length!==count)fail(callee.name+' needs '+count+' arguments.');
          if(callee.name==='device')return context.device(string(args[0]));
          if(callee.name==='endpoint'){
            if(context.endpoint===undefined)fail('the endpoint helper is unavailable in this context.');
            return context.endpoint(string(args[0]));
          }
          return callee.name==='config'?context.config(string(args[0]),string(args[1])):context.table(string(args[0]),string(args[1]));
        }
        if(callee.kind!=='member')return fail('unavailable function.');
        const method=safeName(string(evaluate(callee.key,locals)));
        if(callee.object.kind==='name'&&callee.object.name==='Math'){
          const args=value.args.map(arg=>numeric(evaluate(arg,locals)));if(!math.has(method)||!args.length||(!['min','max'].includes(method)&&args.length!==1))fail('unsupported Math call.');
          const functions:Record<string,(...args:number[])=>number>={abs:Math.abs,floor:Math.floor,ceil:Math.ceil,round:Math.round,min:Math.min,max:Math.max,sqrt:Math.sqrt,trunc:Math.trunc};return numeric(functions[method]!(...args));
        }
        const receiver=evaluate(callee.object,locals);
        if(Array.isArray(receiver)){
          if(receiver.length>10000)throw new ExpressionLimitError('collection exceeds 10,000 values.');charge(receiver.length);
          if(['some','every','find','filter','map'].includes(method)){
            const callback=value.args[0];if(value.args.length!==1||callback?.kind!=='lambda')fail('collection callbacks must be arrow expressions.');
            const output:unknown[]=[];
            for(let index=0;index<receiver.length;index++){
              const scope=new Map(locals);scope.set(callback.parameters[0]!,receiver[index]);if(callback.parameters[1])scope.set(callback.parameters[1],index);
              const answer=evaluate(callback.body,scope);
              if(method==='some'&&answer)return true;if(method==='every'&&!answer)return false;if(method==='find'&&answer)return receiver[index];if(method==='filter'&&answer)output.push(receiver[index]);if(method==='map')output.push(answer);
            }
            return method==='some'?false:method==='every'?true:method==='find'?undefined:output;
          }
          const args=value.args.map(arg=>evaluate(arg,locals));
          if(method==='includes'&&args.length===1)return receiver.includes(args[0]);
          if(method==='at'&&args.length===1){const index=numeric(args[0]);if(!Number.isInteger(index))fail('array index must be an integer.');return receiver.at(index);}
          return fail('unsupported array method '+method+'.');
        }
        if(typeof receiver==='string'){
          string(receiver);charge(receiver.length);const args=value.args.map(arg=>evaluate(arg,locals));
          if(['includes','startsWith','endsWith'].includes(method)&&args.length===1){const argument=string(args[0]);return method==='includes'?receiver.includes(argument):method==='startsWith'?receiver.startsWith(argument):receiver.endsWith(argument);}
          if(!args.length&&['toLowerCase','toUpperCase','trim'].includes(method))return method==='trim'?receiver.trim():method==='toLowerCase'?receiver.toLowerCase():receiver.toUpperCase();
        }
        return fail('this method is unavailable.');
      }
    }
  }
  const result=evaluate(root,new Map());if(typeof result!=='boolean')fail('the result must be true or false.');return result;
}
