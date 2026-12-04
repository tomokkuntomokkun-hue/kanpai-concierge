export function memoryDb(tables={}) {
  return {tables,from(name){
    tables[name] ||= [];let op='select',payload,filter=[],options={};
    const run=()=>{
      const matches=r=>filter.every(fn=>fn(r));let rows=tables[name].filter(matches);
      if(op==='update'){rows.forEach(r=>Object.assign(r,payload));}
      if(op==='delete'){tables[name]=tables[name].filter(r=>!matches(r));}
      if(op==='insert' || op==='upsert'){
        rows=[];
        for(const item of Array.isArray(payload)?payload:[payload]){
          const keys=(options.onConflict || '').split(',');
          const existing=options.onConflict?tables[name].find(r=>keys.every(k=>r[k]===item[k])):null;
          if(existing){if(!options.ignoreDuplicates)Object.assign(existing,item);rows.push(existing);}
          else {const row={...item};tables[name].push(row);rows.push(row);}
        }
      }
      return {data:rows.map(r=>({...r})),error:null};
    };
    const q={select(){return q},eq(k,v){filter.push(r=>r[k]===v);return q},or(expression){const clauses=expression.split(',').map(c=>c.split('.'));filter.push(r=>clauses.some(([key,op,...value])=>op==='is' && value.join('.')==='null'?r[key]==null:op==='neq' && r[key]!=null && r[key]!==value.join('.')));return q},is(k,v){filter.push(r=>v===null?r[k]==null:r[k]===v);return q},lt(k,v){filter.push(r=>r[k]<v);return q},lte(k,v){filter.push(r=>r[k]<=v);return q},order(){return q},limit(){return q},update(p){op='update';payload=p;return q},delete(){op='delete';return q},insert(p){op='insert';payload=p;return q},upsert(p,o){op='upsert';payload=p;options=o || {};return q},async maybeSingle(){const r=run();return {data:r.data[0] || null,error:null}},async single(){const r=run();return {data:r.data[0] || null,error:r.data[0]?null:{message:'missing'}}},then(resolve,reject){return Promise.resolve(run()).then(resolve,reject)}};return q;
  }};
}
