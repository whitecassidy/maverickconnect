function parseCsv(input, state) {
  const lines=[]; let row=[], cell='', quoted=false;
  for(let i=0;i<input.length;i++){const c=input[i];if(c==='"'&&quoted&&input[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=!quoted;else if(!quoted&&(c===','||c===';'||c==='\t')){row.push(cell.trim());cell='';}else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&input[i+1]==='\n')i++;row.push(cell.trim());if(row.some(Boolean))lines.push(row);row=[];cell='';}else cell+=c;}row.push(cell.trim());if(row.some(Boolean))lines.push(row);
  const normalize=s=>String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
  const teams=new Map();for(let id=1;id<=state.teams;id++){const name=state.names[id]||`Team ${id}`;teams.set(normalize(name),id);teams.set(normalize(`Team ${String(id).padStart(2,'0')}`),id);teams.set(normalize(`Team ${id}`),id);}
  const first=lines[0]||[];const start=/team|name/i.test(first[0]||'')?1:0;const updates=new Map(),skipped=[];
  for(const values of lines.slice(start)){const [rawName,rawScore]=values;const team=teams.get(normalize(rawName));const score=Number(rawScore);if(!team){skipped.push({row:rawName,reason:'Unknown team'});continue;}if(rawScore===''||!Number.isFinite(score)){skipped.push({row:rawName,reason:'Score is empty or not numeric'});continue;}if(score<0||score>200){skipped.push({row:rawName,reason:'Score must be 0–200'});continue;}updates.set(team,{team,score});}
  return {rows:[...updates.values()],skipped,duplicates:Math.max(0,lines.length-start-updates.size-skipped.length)};
}
module.exports={parseCsv};
