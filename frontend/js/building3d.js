/* Building viewer. Snapshot geometry only: planFloors() would stash into the project. */
const Building3D = {
  view: null,
  floors(pm = {}) {
    const warnings = [], floors = [];
    const sheets = (pm.floors?.length ? pm.floors : [{id:'single',name:'Plan',level:0,data:pm}])
      .map(f => ({...f, level:Number(f.level)||0})).sort((a,b) => a.level-b.level);
    // Same [lo,hi) convention as planVerticalRunM, without cable allowance.
    const height = f => Number(f.height ?? pm.settings?.floorHeight ?? 3.5) || 0;
    const below = level => sheets.reduce((z,f) => z + (f.level < level ? height(f) : 0),0);
    for (const f of sheets) {
      const data = f.id === pm.activeFloorId ? pm : f.data || {};
      const scale = Number(data.scale?.factor);
      if (!(scale > 0 && Number.isFinite(scale))) {
        warnings.push(`${f.name}: skipped (not calibrated).`);
        continue;
      }
      floors.push({id:f.id, name:f.name, level:f.level, z:below(f.level)-below(0), height:height(f), scale, data});
    }
    if (floors.length > 1) warnings.push('Shared plan origin and axes assumed. Check floor alignment before measuring across levels.');
    if (sheets.some((f,i) => i && f.level !== sheets[i-1].level+1)) warnings.push('Repeated or missing levels: elevations sum listed storey heights only.');
    return {floors,warnings};
  },

  scene(pm) {
    const {floors,warnings} = this.floors(pm), items = [];
    for (const floor of floors) {
      const {data,scale,z} = floor;
      const point = (p,h=0) => [p.x*scale,-p.y*scale || 0,z+h];
      const valid = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
      const put = (layer,name,fill,faces,detail,lines=[]) => items.push({
        key:'b'+items.length, floor:floor.id, level:floor.name, layer,name,fill,faces,lines,detail
      });
      const rooms = [];
      for (const r of data.rooms || []) {
        if ((r.kind && r.kind !== 'room') || !(r.points?.length >= 3) || !r.points.every(valid)) continue;
        const ceiling = +r.ceilH || +r.lighting?.ceilH || +r.fire?.ceilH;
        const h = ceiling > 0 ? ceiling : 2.7;
        const base = r.points.map(p=>point(p)), top = r.points.map(p=>point(p,h));
        const walls = base.map((p,i) => {
          const j = (i+1)%base.length;
          return [p,base[j],top[j],top[i]];
        });
        const info = `Floor ${z.toFixed(2)} m · ceiling ${h.toFixed(2)} m AFF${ceiling>0?'':' (assumed)'}`;
        const name = r.name || 'Room';
        put('floors',name,'#889fb4',[base],info);
        put('walls',name,'#c2d1dd',walls,info);
        put('ceilings',name,'#e5e9ed',[top],info);
        rooms.push({points:r.points,h});
      }
      for (const el of data.elements || []) {
        if (!valid(el)) continue;
        const p = el.props || {}, type = el.type || 'Equipment';
        const board = type === 'bd_db' || type === 'bd_switchboard', light = type === 'bd_light';
        const room = rooms.find(r => this.contains(r.points,el));
        const ceil = room?.h || 2.7;
        let h = +p.mountH || +p.height/1000 || null;
        if (light) {
          if (['area','floodlight'].includes(p.kind)) h = +p.mountH || 8;
          else if (['pendant','wall'].includes(p.mount)) h = +p.hangH || null;
          else h = Math.max(0,ceil-(p.mount==='suspended' ? +p.drop||0 : 0));
        }
        const fallback = board ? 1.5 : type==='bd_socket' ? .3 : /smoke|heat|sensor|detector|light/.test(type) ? ceil : 1.2;
        const anchor = point(el,h ?? fallback);
        const size = board ? [.65,.28,.85] : light ? [.48,.36,.07] : [.22,.22,.22];
        const faces = this.box(anchor,size,+el.rotation||0);
        const detail = `${type.replace(/^bd_/,'')} · ${(h??fallback).toFixed(2)} m AFF${h==null?' (assumed)':''}`
          + (p.circuitNo ? ` · circuit ${p.circuitNo}` : '') + (p.watts ? ` · ${p.watts} W` : '');
        put(board?'boards':light?'lights':'equipment', el.name || p.name || type,
          board?'#9566df':light?'#ffcc48':'#2bb9ac',faces,detail);
        items[items.length-1].anchor = anchor;
      }
      for (const r of data.routes || []) {
        if (!(r.points?.length>=2) || !r.points.every(valid)) continue;
        const controls = r.points.map(p=>point(p,.05));
        const path = [controls[0]];
        for (let i=1;i<controls.length;i++) {
          const b=controls[i-1], c=controls[i], a=controls[i-2]||b, d=controls[i+1]||c;
          if (r.curved && controls.length>2) {
            // Match planRouteLength's 16 intervals per Catmull-Rom span.
            for (let k=1;k<16;k++) {
              const t=k/16, u=1-t;
              path.push(b.map((v,j)=>v*u*u*(1+2*t)+c[j]*t*t*(1+2*u)
                +.5*t*u*(u*(c[j]-a[j])-t*(d[j]-v))));
            }
          }
          path.push(c);
        }
        const lines = path.slice(1).map((p,i)=>[path[i],p]);
        const length = lines.reduce((s,[a,b])=>s+Math.hypot(b[0]-a[0],b[1]-a[1]),0);
        put('routes',r.name || r.cableType || r.type || 'Cable route','#e66435',[],
          `${length.toFixed(2)} m plan · schematic 0.05 m AFF`,lines);
      }
    }
    return {items,floors,warnings};
  },
  contains(poly,p) {
    let inside = false;
    for (let i=0,j=poly.length-1;i<poly.length;j=i++) {
      const a=poly[i], b=poly[j];
      if ((a.y>p.y)!==(b.y>p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside=!inside;
    }
    return inside;
  },
  box([x,y,z],[w,d,h],rotation) {
    const a = -rotation*Math.PI/180, c = Math.cos(a), s = Math.sin(a);
    const bottom = [[-w,-d],[w,-d],[w,d],[-w,d]].map(([u,v])=>[x+(u*c-v*s)/2,y+(u*s+v*c)/2,z-h/2]);
    const top = bottom.map(([u,v])=>[u,v,z+h/2]);
    return [top,bottom.slice().reverse(),...bottom.map((p,i)=>[p,bottom[(i+1)%4],top[(i+1)%4],top[i]])];
  },

  clip(pts,cut) {
    if (!cut) return pts;
    const dist = p => (p[cut.axis]-cut.value)*(cut.flip?-1:1);
    const out=[];
    for (let i=0;i<pts.length;i++) {
      const a=pts[i], b=pts[(i+1)%pts.length], da=dist(a), db=dist(b);
      if (da<=0) out.push(a);
      if (pts.length===2 && i===1) break;
      if (da*db<0) out.push(a.map((v,j)=>v+(b[j]-v)*da/(da-db)));
    }
    return out.length < Math.min(3,pts.length) ? [] : out;
  },

  visible(item) {
    return (!this.only || item.key===this.only) && (!this.floor || item.floor===this.floor) && !this.hidden.has(item.layer);
  },
  draw(v) {
    this.pieces = new Map();
    for (const item of this.model.items) {
      if (!this.visible(item)) continue;
      const pick=item.key, selected=this.selected===pick;
      const shell=['floors','walls','ceilings'].includes(item.layer);
      const alpha = shell ? this.opacity : 1;
      const pieces=[];
      this.pieces.set(pick,pieces);
      for (const face of item.faces) {
        // Section a concave footprint triangle by triangle: a cut can leave disconnected bays.
        const split = this.cut && ['floors','ceilings'].includes(item.layer) && face.length>4;
        const polys = split ? Geom3D.triangulate(face).map(t=>t.map(i=>face[i])) : [face];
        for (const poly of polys) {
          const pts=this.clip(poly,this.cut);
          if (!pts.length) continue;
          pieces.push(pts);
          v.face({pts,pick,lit:true,fill:selected?'#55caff':item.fill,alpha,
            stroke:split?null:selected?'#0080ff':'#456279',lw:selected?2:.7});
        }
      }
      for (const line of item.lines) {
        const pts=this.clip(line,this.cut);
        if (!pts.length) continue;
        pieces.push(pts);
        v.line({pts,pick,stroke:selected?'#00caff':item.fill,lw:selected?5:3});
      }
    }
    if (this.measuring) {
      const [a,b]=this.marks, color='#a12268';
      this.marks.forEach((at,i)=>v.label({at,text:`${i?'B':'A'} · ${at[2].toFixed(2)} m`,color,bold:true,prio:9}));
      if (b) {
        v.line({pts:[a,b],stroke:color,lw:3,layer:5});
        v.label({at:a.map((n,i)=>(n+b[i])/2),text:`${this.distance(a,b).total.toFixed(2)} m`,color,bold:true,prio:10});
      }
    }
  },
  // Recover a world point under the cursor by interpolating projected triangles
  // in the engineering (orthographic) view. Only consider the picked, clipped item.
  pointAt(key,x,y) {
    let hit=null, depth=-Infinity, nearest=8;
    for (const pts of this.pieces.get(key)||[]) {
      const screen=pts.map(p=>this.view.project(...p));
      if (pts.length===2) {
        const [a,b]=screen, dx=b[0]-a[0], dy=b[1]-a[1];
        const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));
        const d=Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy);
        if (d<nearest) {
          nearest=d;
          hit=pts[0].map((v,j)=>v+t*(pts[1][j]-v));
        }
        continue;
      }
      for (const [i,j,k] of Geom3D.triangulate(pts)) {
        const [ax,ay]=screen[i], [bx,by]=screen[j], [cx,cy]=screen[k];
        const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
        if (Math.abs(det)<1e-8) continue;
        const u=((x-ax)*(cy-ay)-(cx-ax)*(y-ay))/det;
        const v=((bx-ax)*(y-ay)-(x-ax)*(by-ay))/det;
        if (Math.min(u,v,1-u-v)<-1e-7) continue;
        const blend = q => q[i]+u*(q[j]-q[i])+v*(q[k]-q[i]);
        const d=blend(screen.map(p=>p[2]));
        if (d>depth) {
          depth=d;
          hit=[0,1,2].map(axis=>blend(pts.map(p=>p[axis])));
        }
      }
    }
    return hit;
  },
  distance(a,b) {
    const plan=Math.hypot(b[0]-a[0],b[1]-a[1]), dz=b[2]-a[2];
    return {plan,dz,total:Math.hypot(plan,dz)};
  },

  bounds() {
    const min=[Infinity,Infinity,Infinity], max=min.map(n=>-n);
    for (const item of this.model.items) {
      if (!this.visible(item)) continue;
      for (const poly of [...item.faces,...item.lines]) for (const p of poly) {
        for (let i=0;i<3;i++) {
          min[i]=Math.min(min[i],p[i]); max[i]=Math.max(max[i],p[i]);
        }
      }
    }
    return Number.isFinite(min[0]) ? [min,max] : null;
  },
  open() {
    if (this.root) this.close();
    Object.assign(this,{model:this.scene(AppState.planMarkup||{}),opacity:.45,hidden:new Set(['ceilings']),
      floor:'',only:null,selected:null,cut:null,measuring:false,marks:[]});
    const root=this.root=document.createElement('dialog');
    root.id='building3d';
    root.setAttribute('aria-label','3D building · read only');
    root.innerHTML=`
      <header><strong>Building 3D</strong><span>Read only</span>
        <select id="b3-floor" aria-label="Storey"><option value="">All floors</option></select>
        <button id="b3-fit">Fit</button><button id="b3-iso">Iso</button><button id="b3-plan">Top</button>
        <button id="b3-close" autofocus>Close</button></header>
      <div class="b3-tools">
        <div id="b3-layers"></div>
        <div class="b3-row">
          <label>Shell opacity <input id="b3-opacity" type="range" min="5" max="100" value="45"></label>
          <label>Section <select id="b3-axis"><option value="">Off</option><option value="0">X</option><option value="1">Y</option><option value="2">Z</option></select></label>
          <input id="b3-cut" type="range" min="0" max="1000" value="500" aria-label="Cut position" hidden>
          <output id="b3-pos"></output><button id="b3-flip" hidden>Flip</button>
          <button id="b3-measure" aria-pressed="false">Measure</button><button id="b3-only" disabled>Isolate</button>
        </div>
        <div id="b3-tour" class="building-tour"></div>
      </div>
      <div id="b3-stage"></div>
      <footer><strong id="b3-info" role="status"></strong><div id="b3-notes"></div></footer>`;
    document.body.append(root);
    root.oncancel=e=>{ e.preventDefault(); this.close(); };
    root.onkeydown=e=>e.stopPropagation();
    root.showModal();
    const q=s=>root.querySelector('#b3-'+s);
    const v=this.view=new View3D(q('stage'),{label:'3D building engineering model',cube:true,gl:true,
      bg:'#eef3f7',animate:true,labelLayout:true});
    v.onDraw=frame=>this.draw(frame);
    v.onClick=(id,e)=>{
      if (e.shiftKey || e.button>0) return;
      if (this.measuring) {
        const pt=this.pointAt(id,...v._pos(e));
        if (!pt) return;
        if (this.marks.length===2) this.marks=[];
        this.marks.push(pt);
      } else this.selected=id || this.only;
      refresh();
    };
    const refresh=()=>{
      const item=this.model.items.find(i=>i.key===this.selected);
      q('only').disabled=!this.only && (!item || this.measuring);
      q('only').textContent=this.only?'End isolation':'Isolate';
      q('measure').setAttribute('aria-pressed',String(this.measuring));
      let text=item ? `${item.name} · ${item.level} · ${item.layer} · ${item.detail}` :
        'Pick an object · Drag to orbit · Shift-drag to pan · Scroll to zoom';
      if (this.measuring) {
        const [a,b]=this.marks;
        text=a ? `A: Z ${a[2].toFixed(2)} m · Pick B` : 'Pick point A on a surface or cable';
        if (b) {
          const {total,plan,dz}=this.distance(a,b);
          text=`3D ${total.toFixed(2)} m · Plan ${plan.toFixed(2)} m · ΔZ ${dz.toFixed(2)} m · Z: ${a[2].toFixed(2)} → ${b[2].toFixed(2)} m · Click to restart`;
        }
      }
      const box=this.bounds();
      q('info').textContent=box ? text : this.model.items.length ? 'No visible geometry. Check floor and layer filters.' : 'No calibrated geometry. Calibrate a plan and add rooms or services.';
      v.redraw();
    };
    const byKey=new Map(this.model.items.map(item=>[item.key,item]));
    v.selection={
      accepts:key=>!this.measuring && byKey.has(key),
      current:()=>this.selected,
      select:key=>{
        this.selected=key;
        if (!key && this.only) setIsolation(null);
        else refresh();
        return byKey.get(key)?.name;
      }
    };
    const fit=()=>{ const box=this.bounds(); if (box) v.fit(...box); };
    const updateCut=()=>{
      const axis=q('axis').value, box=this.bounds();
      const enabled=axis!=='' && !!box;
      q('flip').hidden=q('cut').hidden=!enabled;
      this.cut=enabled ? {axis:+axis,value:box[0][axis]+(box[1][axis]-box[0][axis])*q('cut').value/1000,flip:this.cut?.flip||false} : null;
      q('pos').textContent=enabled?`${this.cut.flip?'≥':'≤'} ${this.cut.value.toFixed(2)} m`:'';
      refresh();
    };
    for (const f of this.model.floors) {
      const option=document.createElement('option');
      option.value=f.id; option.textContent=`${f.name} · L${f.level} · ${f.z.toFixed(2)} m`;
      q('floor').append(option);
    }
    q('floor').onchange=()=>{
      this.floor=this.model.floors.find(f=>String(f.id)===q('floor').value)?.id ?? '';
      this.only=this.selected=null; updateCut(); fit();
    };
    const names={floors:'Floors',walls:'Walls',ceilings:'Ceilings',boards:'DBs',routes:'Cable routes',lights:'Luminaires',equipment:'Equipment'};
    for (const [layer,name] of Object.entries(names)) {
      const label=document.createElement('label'), cb=document.createElement('input');
      cb.type='checkbox'; cb.checked=!this.hidden.has(layer);
      cb.onchange=()=>{
        if (cb.checked) this.hidden.delete(layer); else this.hidden.add(layer);
        this.only=this.selected=null; updateCut();
      };
      label.append(cb,name); q('layers').append(label);
    }
    q('fit').onclick=fit;
    q('iso').onclick=()=>v.setView(-32,36);
    q('plan').onclick=()=>v.setView(0,90);
    q('close').onclick=()=>this.close();
    q('axis').onchange=updateCut;
    q('cut').oninput=updateCut;
    q('flip').onclick=()=>{this.cut.flip=!this.cut.flip; updateCut();};
    q('opacity').oninput=()=>{this.opacity=q('opacity').value/100; v.redraw();};
    const setIsolation=key=>{this.only=key; updateCut(); fit();};
    q('only').onclick=()=>setIsolation(this.only?null:this.selected);
    q('measure').onclick=()=>{this.measuring=!this.measuring; this.marks=[]; refresh();};
    q('notes').textContent=[...this.model.warnings,'Flat room shells; device sizes and missing heights are illustrative. Cables shown 0.05 m above floor.'].join(' ');
    fit(); refresh();
    const host=q('tour');
    if(typeof BuildingTour!=='undefined') BuildingTour.mount(host,this.view,this);
  },
  close() {
    if (!this.root) return;
    if (typeof BuildingTour!=='undefined') BuildingTour.destroy();
    this.view.destroy();
    this.root.remove();
    this.root=this.view=this.model=this.pieces=null;
  }
};
if (typeof module !== 'undefined' && module.exports) module.exports = Building3D;
