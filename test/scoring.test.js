const test = require('node:test');
const assert = require('node:assert/strict');
const {calculateScore,validateScore}=require('../scoring');
const {parseCsv}=require('../csv');
test('Tower Titans score examples',()=>{for(const [detail,score] of [[{floors:6,stable:6,order:true},100],[{floors:5,stable:5,order:false},75],[{floors:4,stable:4,order:false},60],[{floors:6,stable:0,order:true},70],[{floors:3,stable:3,order:true},55]]){assert.equal(calculateScore(1,detail),score);assert.equal(validateScore(1,score,detail),true);}});
test('Decode Chaos score examples',()=>{for(const [detail,score] of [[{puzzles:4,code:true,rules:true},100],[{puzzles:3,code:true,rules:true},90],[{puzzles:4,code:false,rules:true},60],[{puzzles:2,code:false,rules:false},20]])assert.equal(calculateScore(2,detail),score);assert.equal(calculateScore(2,{puzzles:2,code:false,rules:true}),40);});
test('CSV parser accepts separators, names, and last duplicate wins',()=>{const result=parseCsv('Team,Score\nTEAM 01,65\nTeam 1,72\nTeam 2,110\nMissing,30',{teams:3,names:{}});assert.deepEqual(result.rows,[{team:1,score:72}]);assert.equal(result.skipped.length,2);});
