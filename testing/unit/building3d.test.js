const assert = require('node:assert/strict');
const fs = require('node:fs');
const file = '../../frontend/js/building3d.js';
const B = fs.existsSync(__dirname + '/' + file) ? require(file) : {};
const check = (name, fn) => { fn(); console.log('ok', name); };
const pm = {
  activeFloorId:'g', scale:{factor:0.1}, settings:{riserFactor:1.3},
  floors:[{id:'up',name:'Upper',level:2,data:{scale:{factor:0.2}}},
    {id:'g',name:'Ground',level:0,height:4,data:{scale:{factor:99}}},
    {id:'b',name:'Cellar',level:-1,height:3,data:{scale:{factor:0.1}}},
    {id:'u',name:'Unscaled',level:1,height:3,data:{scale:{factor:0}}}]
};
check('live / stored scales, signed physical elevations, no stash', () => {
  const before = JSON.stringify(pm);
  assert.equal(typeof B.floors,'function');
  const {floors,warnings} = B.floors(pm);
  assert.deepEqual(floors.map(f => [f.id,f.z,f.scale]),[['b',-3,.1],['g',0,.1],['up',7,.2]]);
  assert.match(warnings.join(' '), /Unscaled/);
  assert.match(warnings.join(' '), /align/i);
  assert.equal(JSON.stringify(pm),before);
});

const pts = [[0,0],[60,0],[60,50],[0,50]].map(([x,y]) => ({x,y}));
pm.rooms = [{id:'r',points:pts,ceilH:3,name:'Hall'}, {kind:'escape',points:pts}];
pm.floors[0].data.rooms = [{id:'r',points:pts}];
check('room surfaces in metres with ceiling height, per-floor keys', () => {
  assert.equal(typeof B.scene,'function');
  const {items} = B.scene(pm);
  const slabs = items.filter(i => i.layer==='floors');
  assert.equal(slabs.length,2);
  assert.notEqual(slabs[0].key,slabs[1].key);
  assert.deepEqual(slabs[1].faces[0][2],[12,-10,7]);
  assert.deepEqual(items.find(i=>i.layer==='walls').faces[0][2],[6,0,3]);
  assert.deepEqual(items.find(i=>i.layer==='ceilings').faces[0][2],[6,-5,3]);
});

pm.elements = [
  {type:'bd_db',name:'Main',x:0,y:0},
  {type:'bd_light',x:20,y:15,props:{mount:'suspended',drop:.4,mountH:8}},
  {type:'bd_socket',x:30,y:10,props:{height:400}}
];
pm.routes = [{points:pts.slice(0,3),cableType:'Cu'}];
check('service markers respect AFF units, suspension and route lengths', () => {
  const before = JSON.stringify(pm), {items} = B.scene(pm);
  const item = layer => items.find(i=>i.layer===layer);
  assert.equal(item('boards')?.name,'Main');
  assert.deepEqual(item('lights').anchor,[2,-1.5,2.6]);
  assert.equal(item('equipment').anchor[2],.4);
  assert.match(item('routes').detail,/11.00 m/);
  assert.equal(JSON.stringify(pm),before);
});

check('curves follow the Plan Catmull-Rom subdivision, not chords', () => {
  const route = B.scene({...pm,routes:[{...pm.routes[0],curved:true}]}).items.find(i=>i.layer==='routes');
  assert.equal(route.lines.length,32);
  assert.ok(parseFloat(route.detail)>11);
});

global.Geom3D = require('../../frontend/js/geom3d.js');
check('section cuts through polygons and cables, never bridges discarded spans', () => {
  assert.equal(typeof B.clip,'function');
  const cut = {axis:0,value:2};
  const seg = [[0,0,0],[4,0,2]];
  assert.deepEqual(B.clip(seg,cut),[[0,0,0],[2,0,1]]);
  assert.deepEqual(B.clip(seg,{...cut,flip:true}),[[2,0,1],[4,0,2]]);
  const face = B.clip([[0,0,0],[4,0,0],[4,0,3],[0,0,3]],cut);
  assert.equal(face.length,4);
  assert.equal(Math.max(...face.map(p=>p[0])),2);
  assert.deepEqual(B.clip(face,{axis:2,value:-1}),[]);
});

check('draw respects level, layer, transparency, isolation and cuts', () => {
  assert.equal(typeof B.draw,'function');
  const rendered=[];
  const v={face:f=>rendered.push(f),line:f=>rendered.push(f)};
  B.model=B.scene(pm);
  B.hidden = new Set(['boards','lights','equipment','ceilings']);
  B.floor='g'; B.opacity=.25; B.cut={axis:0,value:3};
  B.draw(v);
  assert.ok(rendered.some(f=>f.fill && f.lit && f.alpha===.25));
  assert.ok(rendered.some(f=>!f.fill));
  assert.ok(rendered.every(f=>f.pick && f.pts.every(p=>p[0]<=3 && p[2]<=3)));
  B.only=B.model.items.find(i=>i.layer==='routes').key;
  rendered.length=0; B.draw(v);
  assert.equal(rendered.length,1);
  assert.equal(rendered[0].pick,B.only);
});

check('two clicks on visible faces measure actual positions, signed height, plan and slope', () => {
  assert.equal(typeof B.pointAt,'function');
  B.view={project:(x,y,z)=>[x*30,y*30,z]};
  B.pieces = new Map([['a',[[[0,0,0],[10,0,0],[10,10,0],[0,10,0]]]],
    ['b',[[[0,0,12],[10,0,12],[10,10,12],[0,10,12]]]],['c',[[[0,0,2],[2,0,4]]]]]);
  const a=B.pointAt('a',30,30), b=B.pointAt('b',120,150);
  assert.equal(B.pointAt('a',350,350),null);
  assert.deepEqual(B.pointAt('c',30,0),[1,0,3]);
  assert.deepEqual(B.distance(b,a),{plan:5,dz:-12,total:13});
});

check('viewer lifecycle binds tour, floor filter, section, picks, measurements and teardown', () => {
  assert.equal(typeof B.open,'function');
  const before=JSON.stringify(pm);
  class Node {
    constructor(){this.children=[];this.value='';this.style={};}
    append(...nodes){this.children.push(...nodes);}
    showModal(){this.open=true;}
    remove(){this.removed=true;}
    setAttribute(k,v){this[k]=v;}
    querySelector(s){return this[s] ||= new Node();}
  }
  global.document={body:new Node(),createElement:()=>new Node()};
  global.AppState={planMarkup:pm};
  global.View3D=class {
    fit(a,b){this.bounds=[a,b];}
    redraw(){} destroy(){this.dead=true;}
    project(x,y,z){return [30*x,-30*y,z];}
    _pos(e){return [e.x,e.y];}
    face(){} line(){} label(){}
  };
  let mounted=false;
  global.BuildingTour={mount(host,v,owner){mounted=host.children.length===0 && owner===B && v===B.view;},destroy(){mounted=false;}};
  B.open();
  const root=B.root, v=B.view, q=s=>root.querySelector(s);
  assert.ok(mounted && root.open && v.bounds[1][2]>7);
  q('#b3-floor').value='g'; q('#b3-floor').onchange();
  assert.equal(B.floor,'g');
  q('#b3-axis').value='0'; q('#b3-axis').onchange();
  assert.equal(B.cut.axis,0);
  q('#b3-axis').value=''; q('#b3-axis').onchange();
  v.onDraw(v);
  const slab=B.model.items.find(i=>i.floor==='g' && i.layer==='floors');
  v.onClick(slab.key,{x:30,y:30});
  q('#b3-only').onclick(); assert.equal(B.only,slab.key);
  q('#b3-only').onclick(); assert.ok(!B.only);
  q('#b3-measure').onclick();
  v.onClick(slab.key,{x:30,y:30}); v.onClick(slab.key,{x:120,y:150});
  v.onDraw(v);
  assert.match(q('#b3-info').textContent,/5.00 m/);
  q('#b3-close').onclick();
  assert.ok(!mounted && !B.view && v.dead && root.removed);
  assert.equal(JSON.stringify(pm),before);
});

check('measurement overlay connects labelled endpoints above geometry', () => {
  B.model=B.scene(pm); B.marks=[[0,0,0],[3,4,12]]; B.measuring=true;
  const labels=[], lines=[];
  B.draw({face(){},line:l=>lines.push(l),label:l=>labels.push(l)});
  assert.ok(lines.some(l=>l.layer>2 && l.pts[1][2]===12));
  assert.ok(labels.some(l=>l.text.includes('13.00 m')));
});

check('viewer has a scoped responsive canvas host and tour toolbar', () => {
  const style=__dirname+'/../../frontend/css/building3d.css';
  assert.ok(fs.existsSync(style));
  const css=fs.readFileSync(style,'utf8');
  assert.match(css,/#b3-stage\s*\{[^}]*position:\s*relative/);
  assert.match(css,/@media/);
  assert.match(fs.readFileSync(__dirname+'/'+file,'utf8'),/id="b3-tour" class="building-tour"/);
});

check('View3D keyboard selection reports the same object and clears', () => {
  B.open();
  const item=B.model.items.find(i=>i.layer==='boards'), s=B.view.selection;
  assert.ok(s && s.accepts(item.key));
  assert.match(s.select(item.key),/Main/);
  assert.equal(s.current(),item.key);
  const q=id=>B.root.querySelector('#b3-'+id);
  q('axis').value='2'; q('cut').value='500'; q('axis').onchange();
  const fullBounds=B.view.bounds, fullCut=B.cut.value;
  q('only').onclick();
  assert.notDeepEqual(B.view.bounds,fullBounds);
  s.select(null); assert.equal(s.current(),null);
  assert.equal(B.only,null);
  assert.equal(B.cut.value,fullCut);
  assert.deepEqual(B.view.bounds,fullBounds);
  B.close();
});
