// Runs the code embedded in the n8n exports against the real services: sensor sample or command -> WF06-10 -> saved incident.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {seed}=require('../dist/database/seed'),{setupMonitoring}=require('../dist/modules/duong-monitoring/setup');
const {MonitoringService}=require('../dist/modules/duong-monitoring/monitoring.module');
const {TelemetryService}=require('../dist/modules/telemetry.service'),{DeviceService}=require('../dist/modules/device.service');
const {IncidentReportService}=require('../dist/modules/incident-report.service');
const root=path.join(__dirname,'../..');
const workflow=prefix=>JSON.parse(fs.readFileSync(path.join(root,'n8n-workflows',fs.readdirSync(path.join(root,'n8n-workflows')).find(f=>f.startsWith(prefix))),'utf8'));
function run(prefix,name,input,others={}){
 const code=workflow(prefix).nodes.find(n=>n.name===name).parameters.jsCode,wrap=j=>({first:()=>({json:j}),all:()=>[{json:j}]});
 return new Function('$input','$','$env',code)(wrap(input),n=>wrap(others[n]),{}).map(x=>x.json);
}
// Like TypeORM: raw UPDATE/DELETE return [rows,count].
function wrap(pg){return {query:async(sql,args)=>{
 if(args===undefined)return (await pg.exec(sql)).at(-1)?.rows||[];
 const r=await pg.query(sql,args);return /^\s*(UPDATE|DELETE)\b/i.test(sql)?[r.rows,r.affectedRows??0]:r.rows;
},transaction:fn=>pg.transaction(tx=>fn(wrap(tx)))};}
async function setup(){
 const pg=new PGlite(),db=wrap(pg),dir=path.join(__dirname,'../dist/database/migrations');
 for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.js')).sort())for(const M of Object.values(require(path.join(dir,f))))if(typeof M==='function')await new M().up(db);
 await seed(db);await setupMonitoring(db);
 const incidents=new IncidentReportService(db);
 const wf10=async candidate=>{const [r]=run('10_','Normalize Candidate',{body:candidate});assert.equal(r.valid,true,r.response_body?.message);return incidents.upsertIncident(r.payload);};
 return {pg,db,incidents,wf10};
}
test('WF07-09: hot, humid, stuffy, wasteful and after-hours samples become incidents and recover',async()=>{
 const {pg,db,incidents,wf10}=await setup();try{
  await db.query('DELETE FROM schedules WHERE true',[]); // no schedule = always after hours, whatever time the test runs
  const svc=new MonitoringService(db),ingest=new TelemetryService(db,new DeviceService(db)),runId=randomUUID();
  let clock=Date.now()-200000,sequence=0;svc.clock=()=>clock;
  async function sample(values){
   clock+=10000;
   const {telemetry:t}=await ingest.create({device_id:'ESP32_A101',event_id:randomUUID(),run_id:runId,sequence:sequence++,observed_at:new Date(clock).toISOString(),
    temperature:27,humidity:55,light_percent:65,co2_ppm:650,power_w:420,occupancy_count:0,door_open:false,...values});
   for(const flow of [7,8,9]){
    const context=JSON.parse(JSON.stringify(await svc.context(flow,t.id)));
    const [body]=run('0'+flow,'Danh gia WF'+flow,context);
    const saved=await svc.commit(JSON.parse(JSON.stringify(body)));
    for(const c of run('0'+flow,'Tao incident candidates',saved))await wf10(c);
   }
  }
  for(let i=0;i<5;i++)await sample({temperature:34,humidity:86,co2_ppm:1800,power_w:900,door_open:true});
  const open=await incidents.listIncidents({status:'OPEN'});
  assert.deepEqual(open.map(x=>x.title).sort(),['CO₂ phòng A101 cao: 1800 ppm','Lãng phí điện phòng A101: không có người nhưng vẫn dùng 900 W',
   'Ngoài giờ phòng A101: cửa đang mở','Nhiệt độ phòng A101 cao: 34°C','Độ ẩm phòng A101 cao: 86%'].sort());
  for(let i=0;i<4;i++)await sample({});
  assert.equal((await incidents.listIncidents({status:'RESOLVED'})).length,5);assert.equal((await incidents.listIncidents({status:'OPEN'})).length,0);
 }finally{await pg.close();}
});
test('WF06: failed and timed-out commands open one incident each, close after a later success',async()=>{
 const {pg,db,incidents,wf10}=await setup();try{
  const [d]=await db.query('SELECT id FROM devices WHERE true',[]);let sequence=0;
  const at=s=>new Date(Date.now()-s*1000).toISOString();
  const command=(type,status,ago)=>db.query(`INSERT INTO device_commands(id,device_id,idempotency_key,command_type,action,source,status,requested_at,expires_at,acknowledged_at,sequence)
   OVERRIDING SYSTEM VALUE VALUES($1,$2,$3,$4,'ON','AUTO',$5,$6,$7,$8,$9)`,[randomUUID(),d.id,randomUUID(),type,status,at(ago+60),at(ago),status==='TIMED_OUT'?null:at(ago),1000+ ++sequence]);
  const check=async()=>{
   const list=JSON.parse(JSON.stringify(await incidents.listIncidents()));
   const commands=JSON.parse(JSON.stringify(await db.query(`SELECT c.*,c.id AS command_id,d.code AS device_code FROM device_commands c JOIN devices d ON d.id=c.device_id ORDER BY c.sequence DESC LIMIT $1`,[100])));
   const out=run('06_','Build Command Incidents',{statusCode:200,body:commands},{'GET Incidents':{statusCode:200,body:list}});
   for(const c of out)await wf10(c);return out.length;
  };
  await command('FAN','FAILED',3600);assert.equal(await check(),0,'old failures are not reported');
  await command('FAN','FAILED',60);await command('LIGHT','TIMED_OUT',50);
  assert.equal(await check(),2);assert.equal(await check(),0,'same command is reported once');
  assert.deepEqual((await incidents.listIncidents({status:'OPEN'})).map(x=>[x.severity,x.title]).sort(),
   [['CRITICAL','Thiết bị ESP32_A101 báo lỗi khi điều khiển quạt'],['WARNING','Thiết bị ESP32_A101 không phản hồi lệnh đèn']]);
  const [light]=await incidents.listIncidents({severity:'WARNING'});
  const patched=await incidents.updateIncident(light.id,{status:'RESOLVED',assigned_to:'An'});
  assert.equal(patched.id,light.id);assert.equal((await incidents.detailIncident(light.id)).timeline.at(-1).payload.assigned_to,'An');
  assert.equal(await check(),0,'closing by hand does not reopen the same failure');
  await command('FAN','ACK',30);assert.equal(await check(),1);
  assert.equal((await incidents.listIncidents({status:'OPEN'})).length,0);assert.equal(await check(),0);
 }finally{await pg.close();}
});
