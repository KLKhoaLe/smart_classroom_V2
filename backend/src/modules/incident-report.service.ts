import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { createHash, randomUUID } from 'node:crypto';

const SEVERITIES=['INFO','WARNING','CRITICAL'];
const STATUSES=['OPEN','ACKNOWLEDGED','RESOLVED'];
const INCIDENT_TYPES=['SENSOR_ANOMALY','HIGH_TEMPERATURE','HIGH_HUMIDITY','HIGH_CO2','ENERGY_WASTE','AFTER_HOURS_DOOR','DEVICE_OFFLINE','COMMAND_FAILURE','INVALID_PAYLOAD','CUSTOM'];
function normalizedIncidentTitle(title:string|undefined,type:string,room:string){if(title&&!title.includes('\uFFFD'))return title;const defaults:Record<string,string>={HIGH_TEMPERATURE:`Nhiệt độ phòng ${room} cao`,HIGH_HUMIDITY:`Độ ẩm phòng ${room} cao`,HIGH_CO2:`Nồng độ CO₂ phòng ${room} cao`,ENERGY_WASTE:`Lãng phí điện tại phòng ${room}`,AFTER_HOURS_DOOR:`Cửa phòng ${room} mở ngoài giờ`,DEVICE_OFFLINE:`Thiết bị tại phòng ${room} mất kết nối`,COMMAND_FAILURE:`Lỗi lệnh thiết bị tại phòng ${room}`,INVALID_PAYLOAD:`Dữ liệu gửi lên không hợp lệ tại phòng ${room}`,SENSOR_ANOMALY:`Cảm biến tại phòng ${room} có dữ liệu bất thường`};return defaults[type]||`Sự cố tại phòng ${room}`;}
@Injectable()
export class IncidentReportService {
 constructor(private readonly db:DataSource){}
 async listIncidents(f:any={}){
  const args:any[]=[];const where:string[]=[];
  if(f.room){args.push(f.room);where.push(`(r.code=$${args.length} OR r.id::text=$${args.length})`);}
  if(f.severity){args.push(f.severity);where.push(`i.severity=$${args.length}`);}
  if(f.status){args.push(f.status);where.push(`i.status=$${args.length}`);}
  if(f.type){args.push(f.type);where.push(`i.type=$${args.length}`);}
  if(f.assigned_to){args.push(f.assigned_to);where.push(`i.assigned_to=$${args.length}`);}
  if(f.since){args.push(f.since);where.push(`i.last_seen >= $${args.length}::timestamptz`);}
  const rows=await this.db.query(`SELECT i.*,d.code AS device_code,r.code AS room_code FROM incidents i LEFT JOIN devices d ON d.id=i.device_id LEFT JOIN rooms r ON r.id=COALESCE(i.room_id,d.room_id) ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY i.last_seen DESC LIMIT 200`,args);return rows.map((row:any)=>({...row,title:normalizedIncidentTitle(row.title,row.type,row.room_code||'phòng học')}));
 }
 async detailIncident(id:string){const [row]=await this.db.query(`SELECT i.*,d.code AS device_code,r.code AS room_code FROM incidents i LEFT JOIN devices d ON d.id=i.device_id LEFT JOIN rooms r ON r.id=COALESCE(i.room_id,d.room_id) WHERE i.id=$1`,[id]);if(!row)throw new NotFoundException('Không tìm thấy sự cố.');const timeline=await this.db.query(`SELECT id,event_type,payload,created_at FROM incident_timeline WHERE incident_id=$1 ORDER BY created_at`,[id]);return {...row,title:normalizedIncidentTitle(row.title,row.type,row.room_code||'phòng học'),timeline};}
 async upsertIncident(b: any) {
  const rawType = String(b.type || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  const aliases: Record<string, string> = {
    HOT: 'HIGH_TEMPERATURE',
    TEMPERATURE: 'HIGH_TEMPERATURE',
    HUMIDITY: 'HIGH_HUMIDITY',
    CO2: 'HIGH_CO2',
    CO2_HIGH: 'HIGH_CO2',
    POWER_WASTE: 'ENERGY_WASTE',
    DOOR_AFTER_HOURS: 'AFTER_HOURS_DOOR',
    OFFLINE: 'DEVICE_OFFLINE',
    INVALID_TELEMETRY: 'INVALID_PAYLOAD',
    COMMAND_FAILED: 'COMMAND_FAILURE',
    COMMAND_TIMEOUT: 'COMMAND_FAILURE',
    LATE_ACK: 'COMMAND_FAILURE',
    EMPTY_HIGH_POWER: 'ENERGY_WASTE',
    AFTER_HOURS_ACTIVITY: 'AFTER_HOURS_DOOR',
  };

  const type = aliases[rawType] || rawType;
  const rawSeverity = String(b.severity || '').trim().toUpperCase();

  const severity =
    ({
      LOW: 'INFO',
      MINOR: 'INFO',
      MEDIUM: 'WARNING',
      HIGH: 'CRITICAL',
      SEVERE: 'CRITICAL',
    } as Record<string, string>)[rawSeverity] || rawSeverity;

  if (!INCIDENT_TYPES.includes(type)) {
    throw new BadRequestException('Incident type không hợp lệ.');
  }

  if (!SEVERITIES.includes(severity)) {
    throw new BadRequestException('Severity không hợp lệ.');
  }

  const recovered = b.recovered === true;
  const eventKey = b.event_key?.trim() || null;

  if (recovered && (!eventKey || !b.observed_at)) {
    throw new BadRequestException(
      'Phục hồi cần event_key và observed_at.',
    );
  }

  const time = b.observed_at ? Date.parse(b.observed_at) : Date.now();

  if (!Number.isFinite(time) || time > Date.now() + 60000) {
    throw new BadRequestException(
      'observed_at không hợp lệ hoặc vượt quá 60 giây trong tương lai.',
    );
  }

  const observedAt = new Date(time).toISOString();

  const [device] = b.device_id
    ? await this.db.query(
        `SELECT d.*, r.code room_code
         FROM devices d
         JOIN rooms r ON r.id=d.room_id
         WHERE d.code=$1 OR d.id::text=$1
         LIMIT 1`,
        [b.device_id],
      )
    : [];

  if (b.device_id && !device) {
    throw new NotFoundException('Không tìm thấy thiết bị.');
  }

  const [roomRow] = b.room
    ? await this.db.query(
        `SELECT id,code
         FROM rooms
         WHERE code=$1 OR id::text=$1
         LIMIT 1`,
        [b.room],
      )
    : [];

  if (b.room && !roomRow) {
    throw new NotFoundException('Không tìm thấy phòng.');
  }

  if (device && roomRow && device.room_id !== roomRow.id) {
    throw new BadRequestException(
      'Thiết bị không thuộc phòng đã gửi.',
    );
  }

  const roomId = device?.room_id || roomRow?.id;

  if (!roomId) {
    throw new BadRequestException(
      'Candidate cần device_id hoặc room hợp lệ.',
    );
  }

  const room = roomRow?.code || device?.room_code;
  const title = normalizedIncidentTitle(b.title, type, room);

  const hash = (value: string) =>
    createHash('sha256').update(value).digest('hex');

  // Khóa sự cố được giới hạn theo phòng, thiết bị và loại.
  const key = b.dedup_key
    ? 'V3:' +
      hash(
        JSON.stringify([
          roomId,
          device?.id || null,
          type,
          b.dedup_key,
        ]),
      )
    : `${room}:${type}:${device?.id || 'ROOM'}`;

  // Sắp xếp khóa object để thứ tự thuộc tính JSON
  // không làm thay đổi fingerprint.
  function canonical(value: any): any {
    if (Array.isArray(value)) {
      return value.map(canonical);
    }

    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map(k => [k, canonical(value[k])]),
      );
    }

    return value;
  }

  const fingerprint = hash(
    JSON.stringify(
      canonical({
        key,
        type,
        severity,
        title,
        recovered,
        observed_at: b.observed_at ? observedAt : null,
        details: b.details || {},
      }),
    ),
  );

  return this.db.transaction(async q => {
    // Khóa theo sự kiện để hai request đồng thời
    // không cùng xử lý một event_key.
    if (eventKey) {
      await q.query(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        ['incident-event:' + eventKey],
      );

      const [receipt] = await q.query(
        `SELECT *
         FROM incident_event_receipts
         WHERE event_key=$1`,
        [eventKey],
      );

      if (receipt) {
        if (receipt.fingerprint !== fingerprint) {
          throw new ConflictException(
            'event_key đã được dùng với nội dung khác.',
          );
        }

        // Trả lại kết quả đã lưu, không tăng count,
        // không tạo thêm timeline hoặc notification.
        return {
          ...receipt.result,
          duplicate: true,
          event_duplicate: true,
        };
      }
    }

    await q.query(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      ['incident-signal:' + key],
    );

    const [existing] = await q.query(
      `SELECT *
       FROM incidents
       WHERE dedup_key=$1 AND status<>'RESOLVED'
       FOR UPDATE`,
      [key],
    );

    const [latest] = await q.query(
      `SELECT *
       FROM incidents
       WHERE dedup_key=$1
       ORDER BY last_seen DESC
       LIMIT 1`,
      [key],
    );

    // Bao gồm cả tín hiệu phục hồi đến trước cảnh báo.
    const [lastEvent] = await q.query(
      `SELECT result
       FROM incident_event_receipts
       WHERE result->>'signal_key'=$1
       ORDER BY (result->>'observed_at')::timestamptz DESC
       LIMIT 1`,
      [key],
    );

    const watermark = Math.max(
      lastEvent
        ? Date.parse(lastEvent.result.observed_at)
        : -Infinity,
      latest
        ? new Date(latest.last_seen).getTime()
        : -Infinity,
      latest?.resolved_at
        ? new Date(latest.resolved_at).getTime()
        : -Infinity,
    );

    async function finish(
      row: any,
      action: string,
      extra: any = {},
    ) {
      const result = {
        ...(row || {}),
        ok: true,
        incident_id: row?.id || null,
        event_key: eventKey,
        signal_key: key,
        observed_at: observedAt,
        event_action: action,
        recovered,
        duplicate: false,
        event_duplicate: false,
        ...extra,
      };

      if (eventKey) {
        await q.query(
          `INSERT INTO incident_event_receipts
             (event_key,fingerprint,incident_id,result)
           VALUES($1,$2,$3,$4::jsonb)`,
          [
            eventKey,
            fingerprint,
            row?.id || null,
            JSON.stringify(result),
          ],
        );
      }

      return result;
    }

    // Không để sự kiện đến chậm đảo ngược trạng thái mới.
    if (time <= watermark) {
      return finish(
        existing || latest,
        'IGNORED_STALE',
        { ignored: true },
      );
    }

    // Phục hồi mà không có sự cố mở:
    // ghi nhận sự kiện nhưng không tạo sự cố mới.
    if (recovered && !existing) {
      return finish(
        latest,
        'NO_OPEN_INCIDENT',
        { ignored: true },
      );
    }

    if (recovered) {
      const [row] = await q.query(
        `WITH updated AS (
           UPDATE incidents
           SET status='RESOLVED',
               resolved_at=$2::timestamptz,
               last_seen=$2::timestamptz
           WHERE id=$1
           RETURNING *
         )
         SELECT * FROM updated`,
        [existing.id, observedAt],
      );

      await q.query(
        `INSERT INTO incident_timeline
           (id,incident_id,event_type,payload)
         VALUES($1,$2,'RECOVERED',$3::jsonb)`,
        [
          randomUUID(),
          row.id,
          JSON.stringify({
            event_key: eventKey,
            observed_at: observedAt,
            details: b.details || {},
          }),
        ],
      );

      if (device) {
        await q.query(
          `INSERT INTO device_events
             (id,device_id,event_type,payload)
           VALUES($1,$2,'INCIDENT_RESOLVED',$3::jsonb)`,
          [
            randomUUID(),
            device.id,
            JSON.stringify({
              incident_id: row.id,
              type,
              event_key: eventKey,
            }),
          ],
        );
      }

      return finish(row, 'RESOLVED');
    }

    if (existing) {
      const [row] = await q.query(
        `WITH updated AS (
           UPDATE incidents
           SET severity=$2,
               title=$3,
               details=$4::jsonb,
               count=count+1,
               last_seen=$5::timestamptz
           WHERE id=$1
           RETURNING *
         )
         SELECT * FROM updated`,
        [
          existing.id,
          severity,
          title,
          JSON.stringify(b.details || {}),
          observedAt,
        ],
      );

      await q.query(
        `INSERT INTO incident_timeline
           (id,incident_id,event_type,payload)
         VALUES($1,$2,'REPEATED',$3::jsonb)`,
        [
          randomUUID(),
          row.id,
          JSON.stringify({
            type,
            count: row.count,
            event_key: eventKey,
          }),
        ],
      );

      if (device) {
        await q.query(
          `INSERT INTO device_events
             (id,device_id,event_type,payload)
           VALUES($1,$2,'INCIDENT_REPEATED',$3::jsonb)`,
          [
            randomUUID(),
            device.id,
            JSON.stringify({
              incident_id: row.id,
              type,
            }),
          ],
        );
      }

      return finish(row, 'UPDATED', { duplicate: true });
    }

    const [row] = await q.query(
      `INSERT INTO incidents
         (id,device_id,room_id,dedup_key,type,severity,
          title,details,first_seen,last_seen)
       VALUES(
         $1,$2,$3,$4,$5,$6,$7,$8::jsonb,
         $9::timestamptz,$9::timestamptz
       )
       RETURNING *`,
      [
        randomUUID(),
        device?.id || null,
        roomId,
        key,
        type,
        severity,
        title,
        JSON.stringify(b.details || {}),
        observedAt,
      ],
    );

    await q.query(
      `INSERT INTO app_notifications
         (id,incident_id,kind,title,body)
       VALUES($1,$2,'INCIDENT_OPENED',$3,$4)`,
      [
        randomUUID(),
        row.id,
        row.title,
        `${row.severity}: ${row.type}`,
      ],
    );

    await q.query(
      `INSERT INTO incident_timeline
         (id,incident_id,event_type,payload)
       VALUES($1,$2,'OPENED',$3::jsonb)`,
      [
        randomUUID(),
        row.id,
        JSON.stringify({
          type,
          severity,
          title,
          event_key: eventKey,
        }),
      ],
    );

    if (device) {
      await q.query(
        `INSERT INTO device_events
           (id,device_id,event_type,payload)
         VALUES($1,$2,'INCIDENT_OPENED',$3::jsonb)`,
        [
          randomUUID(),
          device.id,
          JSON.stringify({
            incident_id: row.id,
            type,
            severity,
            title,
          }),
        ],
      );
    }

    return finish(row, 'OPENED');
  });
}
 notifications(){return this.db.query(`SELECT n.*,i.status incident_status,i.severity FROM app_notifications n JOIN incidents i ON i.id=n.incident_id ORDER BY n.created_at DESC LIMIT 100`);}
 async readNotification(id:string){const [n]=await this.db.query(`WITH updated AS (UPDATE app_notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 RETURNING *) SELECT * FROM updated`,[id]);if(!n)throw new NotFoundException('Không tìm thấy thông báo.');return n;}
 async updateIncident(id:string,b:any){if(b.status&&!STATUSES.includes(b.status))throw new BadRequestException('Trạng thái sự cố không hợp lệ.');if(b.severity&&!SEVERITIES.includes(b.severity))throw new BadRequestException('Mức độ sự cố không hợp lệ.');
  return this.db.transaction(async q=>{const [old]=await q.query('SELECT * FROM incidents WHERE id=$1 FOR UPDATE',[id]);if(!old)throw new NotFoundException('Không tìm thấy sự cố.');const status=b.status||old.status;const [row]=await q.query(`WITH updated AS (UPDATE incidents SET status=$2::varchar,severity=$3::varchar,assigned_to=$4,resolved_at=CASE WHEN $2::varchar='RESOLVED' THEN COALESCE(resolved_at,now()) ELSE NULL END,acknowledged_at=CASE WHEN $2::varchar='ACKNOWLEDGED' THEN COALESCE(acknowledged_at,now()) ELSE acknowledged_at END WHERE id=$1 RETURNING *) SELECT * FROM updated`,[id,status,b.severity||old.severity,b.assigned_to===undefined?old.assigned_to:b.assigned_to]);if(old.status!==status||old.assigned_to!==row.assigned_to||old.severity!==row.severity)await q.query(`INSERT INTO incident_timeline(id,incident_id,event_type,payload) VALUES($1,$2,'UPDATED',$3::jsonb)`,[randomUUID(),id,JSON.stringify({from:old.status,to:status,assigned_to:row.assigned_to,severity:row.severity})]);if(old.device_id&&(old.status!==status||old.assigned_to!==row.assigned_to))await q.query(`INSERT INTO device_events(id,device_id,event_type,payload) VALUES($1,$2,'INCIDENT_UPDATED',$3::jsonb)`,[randomUUID(),old.device_id,JSON.stringify({incident_id:id,from:old.status,to:status,assigned_to:row.assigned_to})]);return row;});
 }
 async listReports(f:any={}){const args:any[]=[];const where:string[]=[];if(f.room){args.push(f.room);where.push(`(rooms.code=$${args.length} OR rooms.id::text=$${args.length})`);}for(const [key,col] of [['type','type'],['status','status']] as const)if(f[key]){args.push(f[key]);where.push(`reports.${col}=$${args.length}`);}if(f.from){args.push(f.from);where.push(`period_start >= $${args.length}::timestamptz`);}if(f.to){args.push(f.to);where.push(`period_end <= $${args.length}::timestamptz`);}return this.db.query(`SELECT reports.*,rooms.code room_code FROM reports JOIN rooms ON rooms.id=reports.room_id ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY period_start DESC LIMIT 200`,args);}
 async report(id:string){const [r]=await this.db.query(`SELECT reports.*,rooms.code room_code FROM reports JOIN rooms ON rooms.id=reports.room_id WHERE reports.id=$1`,[id]);if(!r)throw new NotFoundException('Không tìm thấy báo cáo.');return r;}
 async weeklyContext(roomRef:string){const [room]=await this.db.query(`SELECT * FROM rooms WHERE code=$1 OR id::text=$1 LIMIT 1`,[roomRef]);if(!room)throw new NotFoundException('Không tìm thấy phòng.');const [metrics]=await this.db.query(`SELECT count(t.id)::int telemetry_count,avg(t.temperature) avg_temperature,avg(t.humidity) avg_humidity,avg(t.co2_ppm) avg_co2_ppm,COALESCE(sum(t.power_w)*5.0/3600000,0) estimated_kwh,count(DISTINCT date_trunc('day',t.observed_at AT TIME ZONE $2))::int active_days FROM telemetry t JOIN devices d ON d.id=t.device_id WHERE d.room_id=$1 AND t.observed_at>=now()-interval '7 days'`,[room.id,room.timezone]);const [policy]=await this.db.query(`SELECT id,version,config FROM policies WHERE room_id=$1 AND active`,[room.id]);const incidents=await this.db.query(`SELECT i.type,i.severity,count(*)::int count FROM incidents i LEFT JOIN devices d ON d.id=i.device_id WHERE COALESCE(i.room_id,d.room_id)=$1 AND i.first_seen>=now()-interval '7 days' GROUP BY i.type,i.severity ORDER BY count DESC`,[room.id]);return {room:room.code,timezone:room.timezone,period_start:new Date(Date.now()-7*86400000).toISOString(),period_end:new Date().toISOString(),metrics,policy:policy||null,incidents,eligible:Number(metrics.active_days)>=4&&Number(metrics.telemetry_count)>=100};}
 async updateReport(id:string,status:string){if(!['APPROVED','REJECTED'].includes(status))throw new BadRequestException('Chỉ có thể duyệt hoặc từ chối báo cáo.');const [r]=await this.db.query(`UPDATE reports SET status=$2 WHERE id=$1 AND type='WEEKLY' AND status='DRAFT' RETURNING *`,[id,status]);if(!r)throw new NotFoundException('Không tìm thấy bản nháp tuần đang chờ duyệt.');return r;}
 async saveReport(b:any){const [room]=await this.db.query('SELECT id FROM rooms WHERE code=$1 OR id::text=$1 LIMIT 1',[b.room]);if(!room)throw new NotFoundException('Không tìm thấy phòng.');if(!['DAILY','WEEKLY'].includes(b.type))throw new BadRequestException('Loại báo cáo không hợp lệ.');if(Date.parse(b.period_end)<=Date.parse(b.period_start))throw new BadRequestException('Kỳ báo cáo không hợp lệ.');if(b.status&&!['DRAFT','APPROVED','REJECTED'].includes(b.status))throw new BadRequestException('Trạng thái báo cáo không hợp lệ.');
  const [r]=await this.db.query(`INSERT INTO reports(id,room_id,type,period_start,period_end,metrics,summary,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(room_id,type,period_start,period_end) DO UPDATE SET metrics=EXCLUDED.metrics,summary=EXCLUDED.summary,status=EXCLUDED.status RETURNING *`,[b.id||randomUUID(),room.id,b.type,b.period_start,b.period_end,JSON.stringify(b.metrics||{}),b.summary||'',b.status||'DRAFT']);return r;}
 async aggregateDaily(roomRef:string,day?:string){const [room]=await this.db.query(`SELECT id,code,timezone FROM rooms WHERE code=$1 OR id::text=$1 LIMIT 1`,[roomRef]);if(!room)throw new NotFoundException('Không tìm thấy phòng.');const date=day||new Date().toLocaleDateString('sv-SE',{timeZone:room.timezone});const [r]=await this.db.query(`WITH bounds AS (SELECT ($1::date::timestamp AT TIME ZONE $3) AS s,(($1::date+1)::timestamp AT TIME ZONE $3) AS e), t AS (SELECT x.* FROM telemetry x JOIN devices d ON d.id=x.device_id,bounds b WHERE d.room_id=$2 AND x.observed_at>=b.s AND x.observed_at<b.e), c AS (SELECT status,count(*)::int n FROM device_commands x JOIN devices d ON d.id=x.device_id,bounds b WHERE d.room_id=$2 AND x.requested_at>=b.s AND x.requested_at<b.e GROUP BY status), i AS (SELECT count(*)::int n FROM incidents x LEFT JOIN devices d ON d.id=x.device_id,bounds b WHERE COALESCE(x.room_id,d.room_id)=$2 AND x.first_seen>=b.s AND x.first_seen<b.e) SELECT bounds.s period_start,bounds.e period_end,(SELECT COALESCE(avg(power_w)*count(*)*5.0/3600000,0) FROM t) estimated_kwh,(SELECT avg(temperature) FROM t) avg_temperature,(SELECT avg(humidity) FROM t) avg_humidity,(SELECT avg(co2_ppm) FROM t) avg_co2_ppm,(SELECT count(*)::int FROM t) telemetry_count,(SELECT COALESCE(count(*)*5,0) FROM t) online_seconds,COALESCE((SELECT jsonb_object_agg(status,n) FROM c),'{}') command_counts,(SELECT n FROM i) incident_count FROM bounds`,[date,room.id,room.timezone]);const metrics={estimated_kwh:Number(r.estimated_kwh),avg_temperature:r.avg_temperature,avg_humidity:r.avg_humidity,avg_co2_ppm:r.avg_co2_ppm,telemetry_count:r.telemetry_count,online_seconds:Number(r.online_seconds),command_counts:r.command_counts,incident_count:r.incident_count};return this.saveReport({room:room.code,type:'DAILY',period_start:r.period_start,period_end:r.period_end,metrics,summary:`Báo cáo ngày ${date}: ${r.telemetry_count} mẫu telemetry, ${metrics.incident_count} sự cố.`});}
}

