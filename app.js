/* -----JERNONG: รวม JavaScript ทั้งหน้าเว็บและ backend ในไฟล์เดียว----- */
// รันด้วย node app.js เพื่อเปิดเซิร์ฟเวอร์ ส่วนเบราว์เซอร์ทำงานใน startBrowser เท่านั้น
if (typeof window === 'undefined') {
    startServer().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
else {
    window.addEventListener('DOMContentLoaded', startBrowser);
}
// -----Backend: เซิร์ฟเวอร์ ฐานข้อมูล และการตรวจข้อมูล-----
async function startServer() {
    const http = require('node:http');
    const fs = require('node:fs');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const { promisify } = require('node:util');
    const scrypt = promisify(crypto.scrypt);
    const { DatabaseSync } = require('node:sqlite');
    const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
    fs.mkdirSync(dataDirectory, { recursive: true });
    const db = new DatabaseSync(path.join(dataDirectory, 'jernong.sqlite'));
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dogs(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,breed TEXT NOT NULL,sex TEXT NOT NULL,months INTEGER NOT NULL,size TEXT NOT NULL,location TEXT NOT NULL,description TEXT NOT NULL,contact TEXT NOT NULL,photo TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dog_traits(dog_id TEXT NOT NULL REFERENCES dogs(id) ON DELETE CASCADE,trait TEXT NOT NULL,PRIMARY KEY(dog_id,trait));
    CREATE TABLE IF NOT EXISTS favorites(user_id TEXT NOT NULL REFERENCES users(id),dog_id TEXT NOT NULL,PRIMARY KEY(user_id,dog_id));
    CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,dog_id TEXT NOT NULL REFERENCES dogs(id),visitor_id TEXT NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,UNIQUE(dog_id,visitor_id));
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT,conversation_id TEXT NOT NULL REFERENCES conversations(id),sender_id TEXT NOT NULL REFERENCES users(id),body TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,dog_id TEXT NOT NULL REFERENCES dogs(id),applicant_id TEXT NOT NULL REFERENCES users(id),status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,UNIQUE(dog_id,applicant_id));`);
    const run = (sql, ...params) => db.prepare(sql).run(...params);
    const get = (sql, ...params) => db.prepare(sql).get(...params);
    const all = (sql, ...params) => db.prepare(sql).all(...params);
    const fail = (status, message) => {
        const error = new Error(message);
        error.status = status;
        throw error;
    };
    function textField(value, label, max = 100, min = 1) {
        if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
            fail(400, `${label}ต้องมี ${min}–${max} ตัวอักษร`);
        return value.trim();
    }
    function passwordField(value) {
        if (typeof value !== 'string' || value.length < 8 || value.length > 128)
            fail(400, 'รหัสผ่านต้องมี 8–128 ตัวอักษร');
        return value;
    }
    async function passwordHash(value, salt = crypto.randomBytes(16).toString('hex')) {
        return `${salt}:${(await scrypt(value, salt, 64)).toString('hex')}`;
    }
    const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');
    function cookieToken(req) {
        return (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('jernong_session='))?.slice(16) || '';
    }
    function currentUser(req) {
        return get('SELECT u.id,u.name,u.email FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?', tokenHash(cookieToken(req)), Date.now()) || null;
    }
    function requireUser(req) {
        const user = currentUser(req);
        if (!user)
            fail(401, 'กรุณาเข้าสู่ระบบก่อน');
        return user;
    }
    function setSession(res, userId) {
        const token = crypto.randomBytes(32).toString('hex');
        run('DELETE FROM sessions WHERE expires<?', Date.now());
        run('INSERT INTO sessions VALUES(?,?,?)', tokenHash(token), userId, Date.now() + 7 * 86400000);
        res.setHeader('Set-Cookie', `jernong_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${process.env.COOKIE_SECURE === '1' ? '; Secure' : ''}`);
    }
    async function readBody(req) {
        if (!(req.headers['content-type'] || '').startsWith('application/json'))
            fail(415, 'ต้องส่งข้อมูลแบบ JSON');
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
            size += chunk.length;
            if (size > 4500000)
                fail(413, 'ข้อมูลใหญ่เกินไป กรุณาใช้รูปไม่เกิน 3 MB');
            chunks.push(chunk);
        }
        try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!data || Array.isArray(data) || typeof data !== 'object')
                throw Error();
            return data;
        }
        catch {
            fail(400, 'รูปแบบข้อมูลไม่ถูกต้อง');
        }
    }
    function photoField(value) {
        const match = typeof value === 'string' && value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
        if (!match)
            fail(400, 'กรุณาเลือกรูป JPEG, PNG หรือ WebP');
        const bytes = Buffer.from(match[2], 'base64');
        const valid = match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
        if (!valid || !bytes.length || bytes.length > 3 * 1024 * 1024)
            fail(400, 'ไฟล์รูปไม่ถูกต้องหรือใหญ่เกิน 3 MB');
        return value;
    }
    function dogRecord(id) {
        if (typeof id !== 'string')
            fail(400, 'รหัสประกาศไม่ถูกต้อง');
        const dog = get('SELECT * FROM dogs WHERE id=?', id);
        if (!dog)
            fail(404, 'ไม่พบประกาศน้องหมา');
        return dog;
    }
    function memberConversation(id, user) {
        const row = get('SELECT c.*,d.owner_id,d.name AS dog_name FROM conversations c JOIN dogs d ON d.id=c.dog_id WHERE c.id=?', id);
        if (!row || ![row.owner_id, row.visitor_id].includes(user.id))
            fail(404, 'ไม่พบบทสนทนา');
        return row;
    }
    const dogSelect = 'SELECT d.id,d.owner_id,d.name,d.breed,d.sex,d.months,d.size,d.location,d.description,d.created_at,u.name AS owner_name FROM dogs d JOIN users u ON u.id=d.owner_id';
    const allowedTraits = new Set(['friendly', 'people', 'independent', 'active', 'calm']);
    const dogIsReady = "NOT EXISTS (SELECT 1 FROM requests AS accepted WHERE accepted.dog_id=d.id AND accepted.status IN ('accepted','completed'))";
    const dogHasHome = "EXISTS (SELECT 1 FROM requests AS adoption WHERE adoption.dog_id=d.id AND adoption.status='completed')";
    function listDogs(ownerId) {
        const where = ownerId === undefined ? '' : ' WHERE d.owner_id=?';
        const params = ownerId === undefined ? [] : [ownerId];
        const dogs = all(`SELECT d.*, ${dogIsReady} AS ready, ${dogHasHome} AS has_home,
      (SELECT json_group_array(trait) FROM dog_traits WHERE dog_id=d.id) AS traits
      FROM (${dogSelect}) AS d${where} ORDER BY d.created_at DESC`, ...params);
        return dogs.map(d => ({
            ...d, photo: `/api/dogs/${d.id}/photo`, traits: JSON.parse(d.traits), ready: Boolean(d.ready), has_home: Boolean(d.has_home)
        }));
    }
    const attempts = new Map();
    function throttle(req, action, limit) {
        const now = Date.now(), key = `${req.socket.remoteAddress}:${action}`;
        let bucket = attempts.get(key);
        if (!bucket || bucket.until < now) {
            bucket = { count: 0, until: now + 60000 };
            attempts.set(key, bucket);
        }
        if (++bucket.count > limit)
            fail(429, 'ทำรายการบ่อยเกินไป กรุณารอสักครู่');
        if (attempts.size > 10000)
            for (const [k, v] of attempts)
                if (v.until < now)
                    attempts.delete(k);
    }
    function json(res, status, data) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
    }
    const server = http.createServer(async (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'same-origin');
        res.setHeader('X-Frame-Options', 'DENY');
        try {
            const url = new URL(req.url, 'http://localhost');
            const route = url.pathname, method = req.method;
            if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
                fail(405, 'ไม่รองรับคำสั่งนี้');
            if (!['GET', 'HEAD'].includes(method)) {
                if (req.headers.origin) {
                    let origin;
                    try {
                        origin = new URL(req.headers.origin);
                    }
                    catch {
                        fail(403, 'ต้นทางไม่ถูกต้อง');
                    }
                    if (origin.host !== req.headers.host)
                        fail(403, 'ไม่อนุญาตการส่งข้อมูลจากเว็บอื่น');
                }
                if (req.headers['sec-fetch-site'] === 'cross-site')
                    fail(403, 'ไม่อนุญาตการส่งข้อมูลจากเว็บอื่น');
            }
            // -----Backend: สมัครสมาชิก ล็อกอิน ล็อกเอาต์ และตรวจบัญชี-----
            if (route === '/api/health' && method === 'GET')
                return json(res, 200, { ok: true });
            if (route === '/api/me' && method === 'GET')
                return json(res, 200, { user: currentUser(req) });
            if (route === '/api/signup' && method === 'POST') {
                throttle(req, 'signup', 15);
                const body = await readBody(req);
                const name = textField(body.name, 'ชื่อ', 80), email = textField(body.email, 'อีเมล', 254).toLowerCase(), password = passwordField(body.password);
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
                    fail(400, 'อีเมลไม่ถูกต้อง');
                if (body.confirm !== password)
                    fail(400, 'รหัสผ่านกับการยืนยันไม่ตรงกัน');
                const hashed = await passwordHash(password);
                if (get('SELECT id FROM users WHERE email=?', email))
                    fail(409, 'อีเมลนี้สมัครสมาชิกแล้ว');
                const user = {
                    id: crypto.randomUUID(), name, email
                };
                run('INSERT INTO users VALUES(?,?,?,?)', user.id, name, email, hashed);
                setSession(res, user.id);
                return json(res, 201, { user });
            }
            if (route === '/api/login' && method === 'POST') {
                throttle(req, 'login', 20);
                const body = await readBody(req);
                const email = textField(body.email, 'อีเมล', 254).toLowerCase(), password = passwordField(body.password);
                const row = get('SELECT * FROM users WHERE email=?', email);
                const stored = row?.password || '00000000000000000000000000000000:' + '0'.repeat(128);
                const hashed = await passwordHash(password, stored.split(':')[0]);
                if (!crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(hashed)) || !row)
                    fail(401, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
                setSession(res, row.id);
                return json(res, 200, { user: {
                        id: row.id, name: row.name, email: row.email
                    } });
            }
            if (route === '/api/logout' && method === 'POST') {
                run('DELETE FROM sessions WHERE token=?', tokenHash(cookieToken(req)));
                res.setHeader('Set-Cookie', 'jernong_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
                return json(res, 200, { ok: true });
            }
            const profileMatch = route.match(/^\/api\/profiles\/([a-f0-9-]+)$/);
            if (profileMatch && method === 'GET') {
                const profile = get('SELECT id,name FROM users WHERE id=?', profileMatch[1]);
                if (!profile)
                    fail(404, 'ไม่พบโปรไฟล์นี้');
                return json(res, 200, { profile, dogs: listDogs(profile.id) });
            }
            // -----Backend: ประกาศหาบ้านและรูปน้องหมา-----
            if (route === '/api/dogs' && method === 'GET')
                return json(res, 200, { dogs: listDogs() });
            if (route === '/api/dogs' && method === 'POST') {
                const user = requireUser(req);
                throttle(req, 'post', 20);
                const body = await readBody(req);
                const name = textField(body.name, 'ชื่อน้องหมา', 80), breed = textField(body.breed || 'พันธุ์ผสม', 'สายพันธุ์', 80);
                const location = textField(body.location, 'จังหวัด', 100), description = textField(body.description, 'รายละเอียด', 3000, 10), contact = textField(body.contact, 'ข้อมูลติดต่อ', 254);
                if (!['male', 'female'].includes(body.sex) || !['small', 'medium', 'large'].includes(body.size))
                    fail(400, 'กรุณาเลือกเพศและขนาดตัว');
                if (!Number.isInteger(body.months) || body.months < 0 || body.months > 360)
                    fail(400, 'อายุต้องเป็นจำนวนเต็ม 0–360 เดือน');
                if (body.consent !== true)
                    fail(400, 'กรุณายืนยันสิทธิ์ในข้อมูลและรูปภาพ');
                const traits = body.traits === undefined ? [] : body.traits;
                if (!Array.isArray(traits) || traits.length > allowedTraits.size || traits.some(trait => !allowedTraits.has(trait)))
                    fail(400, 'แท็กนิสัยไม่ถูกต้อง');
                const photo = photoField(body.photo), id = crypto.randomUUID();
                db.exec('BEGIN IMMEDIATE');
                try {
                    run('INSERT INTO dogs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, user.id, name, breed, body.sex, body.months, body.size, location, description, contact, photo, Date.now());
                    for (const trait of new Set(traits))
                        run('INSERT INTO dog_traits VALUES(?,?)', id, trait);
                    db.exec('COMMIT');
                }
                catch (error) {
                    db.exec('ROLLBACK');
                    throw error;
                }
                return json(res, 201, { id });
            }
            let match = route.match(/^\/api\/dogs\/([^/]+)\/photo$/);
            if (match && method === 'GET') {
                const dog = dogRecord(match[1]), parts = dog.photo.match(/^data:(image\/[a-z]+);base64,(.+)$/);
                res.writeHead(200, { 'Content-Type': parts[1], 'Cache-Control': 'public,max-age=86400' });
                return res.end(Buffer.from(parts[2], 'base64'));
            }
            // -----Backend: รายการโปรดผูกกับบัญชีผู้ใช้-----
            if (route === '/api/favorites' && method === 'GET') {
                const user = requireUser(req);
                return json(res, 200, { ids: all('SELECT dog_id FROM favorites WHERE user_id=?', user.id).map(r => r.dog_id) });
            }
            match = route.match(/^\/api\/favorites\/([^/]+)$/);
            if (match && ['PUT', 'DELETE'].includes(method)) {
                const user = requireUser(req), id = match[1];
                if (!/^sample-(?:[1-9]|10|11)$/.test(id))
                    dogRecord(id);
                if (method === 'PUT')
                    run('INSERT OR IGNORE INTO favorites VALUES(?,?)', user.id, id);
                else
                    run('DELETE FROM favorites WHERE user_id=? AND dog_id=?', user.id, id);
                return json(res, 200, { ok: true });
            }
            // -----Backend: คำขอรับเลี้ยงและการตอบรับของเจ้าของประกาศ-----
            if (route === '/api/requests' && method === 'POST') {
                const user = requireUser(req), body = await readBody(req), dog = dogRecord(body.dog_id);
                if (dog.owner_id === user.id)
                    fail(400, 'ส่งคำขอถึงประกาศตัวเองไม่ได้');
                run(`INSERT INTO requests(id,dog_id,applicant_id,created_at)
          SELECT ?,d.id,?,? FROM dogs AS d WHERE d.id=? AND ${dogIsReady}
          ON CONFLICT(dog_id,applicant_id) DO NOTHING`, crypto.randomUUID(), user.id, Date.now(), dog.id);
                const request = get('SELECT * FROM requests WHERE dog_id=? AND applicant_id=?', dog.id, user.id);
                if (!request)
                    fail(409, 'ประกาศนี้ปิดรับคำขอแล้ว');
                return json(res, 200, { request });
            }
            if (route === '/api/requests/pending-count' && method === 'GET') {
                const user = requireUser(req);
                const { count } = get(`SELECT COUNT(*) AS count FROM requests r JOIN dogs d ON d.id=r.dog_id
          WHERE d.owner_id=? AND r.status='pending'`, user.id);
                return json(res, 200, { count });
            }
            if (route === '/api/requests' && method === 'GET') {
                const user = requireUser(req);
                const rows = all(`SELECT r.*,d.name AS dog_name,d.owner_id,u.name AS applicant_name,${dogIsReady} AS dog_ready
          FROM requests r JOIN dogs d ON d.id=r.dog_id JOIN users u ON u.id=r.applicant_id
          WHERE r.applicant_id=? OR d.owner_id=? ORDER BY r.created_at DESC`, user.id, user.id);
                return json(res, 200, { outgoing: rows.filter(r => r.applicant_id === user.id), incoming: rows.filter(r => r.owner_id === user.id) });
            }
            match = route.match(/^\/api\/requests\/([^/]+)$/);
            if (match && method === 'PATCH') {
                const user = requireUser(req), body = await readBody(req);
                const row = get('SELECT r.*,d.owner_id FROM requests r JOIN dogs d ON d.id=r.dog_id WHERE r.id=?', match[1]);
                if (!row || row.owner_id !== user.id)
                    fail(404, 'ไม่พบคำขอ');
                if (!['accepted', 'declined', 'completed'].includes(body.status))
                    fail(400, 'สถานะไม่ถูกต้อง');
                if (body.status === 'completed') {
                    db.exec('BEGIN IMMEDIATE');
                    try {
                        const result = run(`UPDATE requests SET status='completed' WHERE id=? AND (
              status='completed' OR (status='accepted' AND NOT EXISTS (
                SELECT 1 FROM requests WHERE dog_id=? AND status='completed'
              ))
            )`, row.id, row.dog_id);
                        if (!result.changes)
                            fail(409, 'คำขอนี้ยังยืนยันการส่งมอบไม่ได้');
                        run("UPDATE requests SET status='closed' WHERE dog_id=? AND status IN ('pending','accepted')", row.dog_id);
                        db.exec('COMMIT');
                    }
                    catch (error) {
                        db.exec('ROLLBACK');
                        throw error;
                    }
                }
                else {
                    const result = run(`UPDATE requests SET status=? WHERE id=? AND status NOT IN ('completed','closed') AND (
            ?='declined' OR NOT EXISTS (
              SELECT 1 FROM requests AS accepted WHERE accepted.dog_id=? AND accepted.status IN ('accepted','completed') AND accepted.id<>?
            ))`, body.status, row.id, body.status, row.dog_id, row.id);
                    if (!result.changes)
                        fail(409, 'คำขอนี้อัปเดตไม่ได้แล้ว กรุณาดูสถานะล่าสุด');
                }
                return json(res, 200, { ok: true });
            }
            // -----Backend: ห้องแชท ข้อความ และสิทธิ์ของคู่สนทนา-----
            if (route === '/api/conversations' && method === 'POST') {
                const user = requireUser(req), body = await readBody(req), dog = dogRecord(body.dog_id);
                if (dog.owner_id === user.id)
                    fail(400, 'เริ่มแชทกับตัวเองไม่ได้');
                run('INSERT OR IGNORE INTO conversations VALUES(?,?,?,?)', crypto.randomUUID(), dog.id, user.id, Date.now());
                return json(res, 200, { conversation: get('SELECT id FROM conversations WHERE dog_id=? AND visitor_id=?', dog.id, user.id) });
            }
            if (route === '/api/conversations' && method === 'GET') {
                const user = requireUser(req);
                const rows = all(`SELECT c.id,c.dog_id,c.visitor_id,d.owner_id,d.name AS dog_name,o.name AS owner_name,v.name AS visitor_name,
          (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_message
          FROM conversations c JOIN dogs d ON d.id=c.dog_id JOIN users o ON o.id=d.owner_id JOIN users v ON v.id=c.visitor_id
          WHERE c.visitor_id=? OR d.owner_id=? ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE conversation_id=c.id),c.created_at) DESC`, user.id, user.id);
                return json(res, 200, { conversations: rows.map(r => ({ ...r, other_name: r.owner_id === user.id ? r.visitor_name : r.owner_name })) });
            }
            match = route.match(/^\/api\/conversations\/([^/]+)\/messages$/);
            if (match && ['GET', 'POST'].includes(method)) {
                const user = requireUser(req);
                memberConversation(match[1], user);
                if (method === 'GET') {
                    const after = Number(url.searchParams.get('after') || 0);
                    if (!Number.isSafeInteger(after) || after < 0)
                        fail(400, 'ตำแหน่งข้อความไม่ถูกต้อง');
                    return json(res, 200, { messages: all('SELECT id,sender_id,body,created_at FROM messages WHERE conversation_id=? AND id>? ORDER BY id LIMIT 200', match[1], after) });
                }
                throttle(req, 'message', 80);
                const body = await readBody(req), message = textField(body.body, 'ข้อความ', 2000);
                const result = run('INSERT INTO messages(conversation_id,sender_id,body,created_at) VALUES(?,?,?,?)', match[1], user.id, message, Date.now());
                return json(res, 201, { message: get('SELECT id,sender_id,body,created_at FROM messages WHERE id=?', Number(result.lastInsertRowid)) });
            }
            // -----Backend: ให้บริการเฉพาะไฟล์หน้าเว็บ ไม่เปิดฐานข้อมูลให้ดาวน์โหลด-----
            if (route.startsWith('/api/'))
                fail(404, 'ไม่พบรายการที่ร้องขอ');
            const legacy = {
                '/dogs.html': 'dogs', '/favorites.html': 'favorites', '/adopt.html': 'adopt', '/requests.html': 'requests', '/auth.html': url.searchParams.get('mode') === 'signup' ? 'signup' : 'login'
            };
            if (legacy[route]) {
                res.writeHead(302, { Location: '/#' + legacy[route] });
                return res.end();
            }
            const staticFiles = {
                '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'], '/styles.css': ['styles.css', 'text/css'], '/app.js': ['app.js', 'text/javascript']
            };
            const file = staticFiles[route];
            if (!file || !['GET', 'HEAD'].includes(method))
                fail(404, 'ไม่พบหน้านี้');
            res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
            res.end(method === 'HEAD' ? undefined : fs.readFileSync(path.join(__dirname, file[0])));
        }
        catch (error) {
            if (!error.status)
                console.error(error);
            if (!res.headersSent)
                json(res, error.status || 500, { error: error.status ? error.message : 'เซิร์ฟเวอร์ทำรายการไม่สำเร็จ กรุณาลองใหม่' });
            else
                res.end();
        }
    });
    server.on('error', error => {
        console.error(error.code === 'EADDRINUSE' ? 'พอร์ตถูกใช้อยู่ ลองตั้ง $env:PORT=3001 แล้วรันใหม่' : error.message);
        process.exitCode = 1;
    });
    server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => console.log(`JERNONG ready: http://${process.env.HOST || '127.0.0.1'}:${server.address().port}`));
    function shutdown() {
        server.close(() => {
            db.close();
            process.exit(0);
        });
        server.closeIdleConnections();
    }
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}
// -----Frontend: ตัวช่วยเรียก backend และสถานะของเว็บไซต์-----
async function startBrowser() {
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
    const state = {
        user: null, dogs: [], favorites: new Set(), page: 'home', conversation: null, lastMessage: 0, routeVersion: 0, loadingChat: false
    };
    let nextRoute = '';
    let toastTimer, previewURL, visibleLimit = 11;
    const sizes = {
        small: 'ขนาดเล็ก', medium: 'ขนาดกลาง', large: 'ขนาดใหญ่'
    };
    const sexes = { male: 'เพศผู้', female: 'เพศเมีย' };
    const statuses = {
        pending: 'กำลังพิจารณา', accepted: 'ตอบรับแล้ว', declined: 'ไม่รับคำขอ', completed: 'น้องได้บ้านแล้ว', closed: 'ประกาศปิดรับคำขอแล้ว'
    };
    function adoptionLabel(dog) {
        return dog.has_home ? 'น้องได้บ้านแล้ว' : 'ตอบรับคำขอแล้ว';
    }
    function age(months) {
        if (months < 12) {
            return months + " เดือน";
        }
        const years = Math.floor(months / 12);
        const remainingMonths = months % 12;
        if (remainingMonths === 0) {
            return years + " ขวบ";
        }
        return years + " ขวบ " + remainingMonths + " เดือน";
    }
    function notice(message) {
        document.getElementById('app-status').textContent = message;
        document.getElementById('app-status').hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => document.getElementById('app-status').hidden = true, 6000);
    }
    async function api(path, options = {}) {
        let response;
        try {
            response = await fetch('/api' + path, {
                credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers }, body: options.body === undefined ? undefined : JSON.stringify(options.body)
            });
        }
        catch {
            throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาเปิด node app.js และเข้าเว็บผ่าน http://127.0.0.1:3000');
        }
        let data;
        try {
            data = await response.json();
        }
        catch {
            throw new Error('กรุณาเปิดเว็บผ่านเซิร์ฟเวอร์ node app.js');
        }
        if (!response.ok) {
            const error = new Error(data.error || 'ทำรายการไม่สำเร็จ');
            error.status = response.status;
            throw error;
        }
        return data;
    }
    function needLogin() {
        if (state.user)
            return true;
        nextRoute = location.hash;
        location.hash = 'login';
        notice('กรุณาเข้าสู่ระบบก่อน');
        return false;
    }
    function bindForm(selector, callback) {
        const form = document.querySelector(selector);
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const button = form.querySelector('[type="submit"]'), message = form.querySelector('.form-message');
            if (button.disabled)
                return;
            button.disabled = true;
            message.textContent = 'กำลังทำรายการ...';
            message.classList.remove('error');
            try {
                await callback(form, new FormData(form));
            }
            catch (error) {
                message.textContent = error.message;
                message.classList.add('error');
            }
            finally {
                button.disabled = false;
            }
        });
    }
    // -----Frontend: ตัวอย่างน้องหมาจากดีไซน์เดิม ไม่ใช่ประกาศของผู้ใช้-----
    const sampleCards = Array.from(document.querySelectorAll('#dog-grid .dog-card'));
    const samples = sampleCards.map((card, index) => ({
        id: `sample-${index + 1}`, name: card.querySelector('h3').textContent, breed: card.querySelector('.dog-info p').textContent.split(' · ')[0],
        keywords: card.dataset.name, sex: card.dataset.sex, months: Number(card.dataset.months), size: card.dataset.size,
        traits: card.dataset.traits.split(' '), ready: card.dataset.ready === 'true', photo: card.querySelector('img').src, sample: true,
        description: 'น้องหมาตัวอย่างจากดีไซน์เว็บไซต์เดิม สามารถบันทึกรายการโปรดได้ ส่วนการส่งคำขอและแชทใช้กับประกาศที่สมาชิกลงจริง', location: 'ข้อมูลตัวอย่าง', created_at: 0
    }));
    async function loadDogs() {
        const data = await api('/dogs');
        state.dogs = [...data.dogs, ...samples];
    }
    async function loadFavorites() {
        state.favorites = new Set(state.user ? (await api('/favorites')).ids : []);
        updateHearts();
    }
    function updateHearts() {
        Array.from(document.querySelectorAll('[data-favorite]')).forEach(button => {
            const active = state.favorites.has(button.dataset.favorite);
            button.classList.toggle('is-favorite', active);
            button.classList.toggle('active', active);
            button.textContent = active ? '♥' : '♡';
            button.setAttribute('aria-pressed', String(active));
        });
        Array.from(document.querySelectorAll('.favorite-count')).forEach(el => el.textContent = state.favorites.size ? `(${state.favorites.size})` : '');
    }
    async function toggleFavorite(id) {
        if (!needLogin())
            return;
        const saved = state.favorites.has(id);
        await api('/favorites/' + encodeURIComponent(id), { method: saved ? 'DELETE' : 'PUT' });
        if (saved) {
            state.favorites.delete(id);
        }
        else {
            state.favorites.add(id);
        }
        updateHearts();
        if (state.page === 'favorites')
            renderDogs();
    }
    // -----Frontend: หน้าล็อกอิน สมัครสมาชิก และออกจากระบบ-----
    const accountContainers = Array.from(document.querySelectorAll('.account,.account-links'));
    const originalAccounts = accountContainers.map(el => el.innerHTML);
    function renderAccounts() {
        accountContainers.forEach((el, i) => {
            el.innerHTML = state.user ? `<a class="account-name" href="#profile/${encodeURIComponent(state.user.id)}" title="ดูโปรไฟล์ของฉัน">${escape(state.user.name)}</a><a href="#home" data-logout>LOG OUT</a>` : originalAccounts[i];
        });
    }
    function showAuth(mode) {
        for (const name of ['login', 'signup', 'forgot'])
            document.querySelector('#' + name + '-form').hidden = name !== mode;
        Array.from(document.querySelectorAll('.auth-tab')).forEach(tab => {
            tab.classList.toggle('active', tab.dataset.mode === mode);
            tab.hidden = mode === 'forgot';
            tab.setAttribute('aria-selected', String(tab.dataset.mode === mode));
        });
    }
    Array.from(document.querySelectorAll('[data-mode]')).forEach(button => button.addEventListener('click', () => location.hash = button.dataset.mode));
    for (const name of ['login', 'signup'])
        bindForm('#' + name + '-form', async (form, data) => {
            const body = Object.fromEntries(data);
            if (name === 'signup' && body.password !== body.confirm)
                throw new Error('รหัสผ่านกับการยืนยันไม่ตรงกัน');
            const result = await api('/' + name, { method: 'POST', body });
            state.user = result.user;
            await loadFavorites();
            renderAccounts();
            form.reset();
            form.querySelector('.form-message').textContent = '';
            const destination = nextRoute || '#home';
            nextRoute = '';
            location.hash = destination;
            notice('เข้าสู่ระบบแล้ว ยินดีต้อนรับ ' + state.user.name);
        });
    bindForm('#forgot-form', async () => {
        throw new Error('ยังไม่มีบริการส่งอีเมลรีเซ็ตรหัสผ่าน กรุณาติดต่อผู้ดูแลเว็บไซต์');
    });
    // -----Frontend: ค้นหา กรอง เรียงลำดับ และรายการโปรด-----
    function renderDogs() {
        const query = document.getElementById('search-name').value.trim().toLocaleLowerCase('th'), sex = document.getElementById('filter-sex').value, selectedAge = document.getElementById('filter-age').value;
        const selectedSizes = Array.from(document.querySelectorAll('.filters input[name="size"]:checked')).map(el => el.value), traits = Array.from(document.querySelectorAll('.filters input[name="trait"]:checked')).map(el => el.value);
        const ready = Boolean(document.querySelector('.filters input[name="status"]:checked'));
        const dogs = state.dogs.filter(d => (!query || `${d.name} ${d.breed} ${d.keywords || ''}`.toLocaleLowerCase('th').includes(query))
            && (sex === 'all' || d.sex === sex) && (selectedAge === 'all' || (d.months < 12 ? 'puppy' : d.months <= 60 ? 'adult' : 'senior') === selectedAge)
            && (!selectedSizes.length || selectedSizes.includes(d.size)) && traits.every(t => d.traits.includes(t)) && (!ready || d.ready)
            && (state.page !== 'favorites' || state.favorites.has(d.id)));
        const sort = document.getElementById('sort-order').value;
        dogs.sort(function (firstDog, secondDog) {
            if (sort === 'name') {
                return firstDog.name.localeCompare(secondDog.name, 'th');
            }
            if (sort === 'age') {
                return firstDog.months - secondDog.months;
            }
            return secondDog.created_at - firstDog.created_at;
        });
        document.getElementById('dog-grid').innerHTML = dogs.slice(0, visibleLimit).map(d => `<article class="dog-card"><div class="dog-image"><a href="#detail/${encodeURIComponent(d.id)}" aria-label="ดูข้อมูล ${escape(d.name)}"><img src="${escape(d.photo)}" alt="${escape(d.name)}" loading="lazy"></a><span class="ear ear-left"></span><span class="ear ear-right"></span><button class="heart" type="button" data-favorite="${escape(d.id)}" aria-label="บันทึก ${escape(d.name)} ในรายการโปรด">♡</button></div><div class="dog-info"><h3><a href="#detail/${encodeURIComponent(d.id)}">${escape(d.name)}</a></h3><p>${escape(d.breed)} · ${sexes[d.sex]} · ${age(d.months)}</p>${d.owner_name ? `<p>โดย <a class="profile-link" href="#profile/${encodeURIComponent(d.owner_id)}">${escape(d.owner_name)}</a></p>` : ''}<span class="dog-size">${sizes[d.size]}</span>${!d.sample && !d.ready ? `<p>${adoptionLabel(d)}</p>` : ''}</div></article>`).join('');
        document.getElementById('result-count').textContent = `พบน้องหมาทั้งหมด ${dogs.length} ตัว`;
        document.getElementById('no-results').hidden = dogs.length > 0;
        document.getElementById('load-more').hidden = dogs.length <= visibleLimit;
        document.getElementById('dogs-title').textContent = state.page === 'favorites' ? 'รายการโปรดของฉัน' : 'ค้นหาน้องหมา';
        updateHearts();
    }
    for (const selector of ['#search-name', '#filter-sex', '#filter-age', '#sort-order'])
        document.querySelector(selector).addEventListener('input', renderDogs);
    Array.from(document.querySelectorAll('.filters input')).forEach(el => el.addEventListener('change', renderDogs));
    function clearFilters() {
        document.getElementById('search-name').value = '';
        document.getElementById('filter-sex').value = 'all';
        document.getElementById('filter-age').value = 'all';
        document.getElementById('sort-order').value = 'new';
        Array.from(document.querySelectorAll('.filters input')).forEach(el => el.checked = false);
        renderDogs();
    }
    document.getElementById('clear-filters').addEventListener('click', clearFilters);
    document.getElementById('reset-filters').addEventListener('click', clearFilters);
    document.getElementById('load-more').addEventListener('click', () => {
        visibleLimit += 11;
        renderDogs();
    });
    // -----Frontend: หน้าแรกและการ์ดหมาแนะนำ คงโครงสร้างเดิม-----
    let featuredIndex = 0;
    const featuredNames = ['มะลิ', 'บ๊วย', 'ถุงเงิน'];
    function renderFeatured(step = 0) {
        featuredIndex = (featuredIndex + step + featuredNames.length) % featuredNames.length;
        const dog = samples.find(d => d.name === featuredNames[featuredIndex]);
        if (!dog)
            return;
        document.getElementById('feature-name').textContent = dog.name;
        document.getElementById('feature-sex').textContent = sexes[dog.sex];
        document.getElementById('feature-age').textContent = age(dog.months);
        document.getElementById('feature-size').textContent = sizes[dog.size];
        document.getElementById('feature-image').src = dog.photo;
        document.getElementById('feature-image').alt = dog.name;
        document.querySelector('.like').dataset.favorite = dog.id;
        updateHearts();
    }
    document.querySelector('.prev').addEventListener('click', () => renderFeatured(-1));
    document.querySelector('.next').addEventListener('click', () => renderFeatured(1));
    renderFeatured();
    // -----Frontend: ลงประกาศหาบ้านและอัปโหลดรูป-----
    document.getElementById('dog-photo').addEventListener('change', () => {
        if (previewURL)
            URL.revokeObjectURL(previewURL);
        const file = document.getElementById('dog-photo').files[0];
        document.getElementById('photo-preview').hidden = true;
        if (!file)
            return;
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024) {
            notice('กรุณาใช้รูป JPEG, PNG หรือ WebP ไม่เกิน 3 MB');
            document.getElementById('dog-photo').value = '';
            return;
        }
        previewURL = URL.createObjectURL(file);
        document.getElementById('photo-preview').src = previewURL;
        document.getElementById('photo-preview').hidden = false;
    });
    bindForm('#adopt-form', async (form, data) => {
        if (!needLogin())
            return;
        const file = document.getElementById('dog-photo').files[0];
        if (!file)
            throw new Error('กรุณาเลือกรูปน้องหมา');
        const photo = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('อ่านรูปไม่สำเร็จ'));
            reader.readAsDataURL(file);
        });
        const body = {
            ...Object.fromEntries(data), months: Number(data.get('months')), consent: data.get('consent') === 'on', traits: data.getAll('traits'), photo
        };
        const result = await api('/dogs', { method: 'POST', body });
        await loadDogs();
        form.reset();
        document.getElementById('photo-preview').hidden = true;
        form.querySelector('.form-message').textContent = '';
        location.hash = 'detail/' + result.id;
        notice('ลงประกาศหาบ้านให้น้องแล้ว 🐶');
    });
    // -----Frontend: รายละเอียดน้องหมา ส่งคำขอ และเริ่มบทสนทนา-----
    function renderDetail(id) {
        const dog = state.dogs.find(d => d.id === id), container = document.getElementById('dog-detail');
        if (!dog) {
            container.innerHTML = '<p>ไม่พบประกาศนี้ <a href="#dogs">กลับไปค้นหาน้องหมา</a></p>';
            return;
        }
        const owned = state.user?.id === dog.owner_id;
        const requestAction = dog.ready ? `<button class="button button-brown" data-request="${escape(dog.id)}">ส่งคำขอรับเลี้ยง</button>` : '';
        const adoptionStatus = !dog.sample && !dog.ready ? `<p>${adoptionLabel(dog)}</p>` : '';
        container.innerHTML = `<img class="detail-photo" src="${escape(dog.photo)}" alt="${escape(dog.name)}"><div class="detail-copy"><h2>${escape(dog.name)}</h2><p>${escape(dog.breed)} · ${sexes[dog.sex]} · ${age(dog.months)} · ${sizes[dog.size]}</p><p>จังหวัด: ${escape(dog.location)}</p><p>${escape(dog.description)}</p>${adoptionStatus}${dog.owner_name ? `<p>ผู้ดูแล <a class="profile-link" href="#profile/${encodeURIComponent(dog.owner_id)}">${escape(dog.owner_name)}</a></p>` : ''}<div class="detail-actions"><button class="button button-peach" data-favorite="${escape(dog.id)}" aria-label="บันทึกในรายการโปรด">♡</button>${dog.sample ? '<p>ข้อมูลตัวอย่าง สมัครสมาชิกและลงประกาศจริงเพื่อใช้งานคำขอและแชท</p>' : owned ? '<a class="button button-brown" href="#requests">ดูคำขอรับเลี้ยง</a>' : `${requestAction}<button class="button button-peach" data-chat-dog="${escape(dog.id)}">แชทกับผู้ดูแล</button>`}<a class="button button-peach" href="#dogs">กลับหน้าค้นหา</a></div></div>`;
        updateHearts();
    }
    async function renderProfile(id, version) {
        const overview = document.getElementById('profile-overview'), posts = document.getElementById('profile-posts');
        overview.hidden = true;
        posts.replaceChildren();
        document.getElementById('profile-status').textContent = 'กำลังโหลดโปรไฟล์…';
        try {
            const { profile, dogs } = await api('/profiles/' + encodeURIComponent(id));
            if (version !== state.routeVersion)
                return;
            document.getElementById('profile-name').textContent = profile.name;
            posts.innerHTML = dogs.length ? dogs.map(dog => `
        <article class="profile-post">
          <a href="#detail/${encodeURIComponent(dog.id)}" aria-label="ดูประกาศ ${escape(dog.name)}"><img src="${escape(dog.photo)}" alt="" loading="lazy"></a>
          <div>
            <h3><a class="profile-link" href="#detail/${encodeURIComponent(dog.id)}">${escape(dog.name)}</a></h3>
            <p class="profile-post-meta">${new Date(dog.created_at).toLocaleDateString('th-TH')}${dog.ready ? '' : ` · ${adoptionLabel(dog)}`}</p>
            <p class="profile-post-description">${escape(dog.description)}</p>
          </div>
        </article>`).join('') : '<p class="profile-post-meta">ยังไม่มีประกาศหาบ้าน</p>';
            document.getElementById('profile-status').textContent = '';
            overview.hidden = false;
        }
        catch (error) {
            if (version === state.routeVersion)
                document.getElementById('profile-status').textContent = error.message;
        }
    }
    const requestBadges = Array.from(document.querySelectorAll('nav a[href="#requests"]')).map(link => {
        const badge = document.createElement('span');
        badge.className = 'request-badge';
        badge.hidden = true;
        link.append(' ', badge);
        return badge;
    });
    function updateRequestBadges(count) {
        for (const badge of requestBadges) {
            badge.hidden = count === 0;
            badge.textContent = count;
            badge.setAttribute('aria-label', `${count} คำขอรอพิจารณา`);
        }
    }
    function requestActions(request) {
        const id = escape(request.id);
        if (request.status === 'pending') {
            return `${request.dog_ready ? `<button class="button button-peach" data-request-id="${id}" data-status="accepted">ตอบรับ</button>` : ''}
        <button class="button button-peach" data-request-id="${id}" data-status="declined">ปฏิเสธ</button>`;
        }
        if (request.status === 'accepted') {
            return `<details class="request-completion">
        <summary class="button button-brown">น้องได้บ้านแล้ว</summary>
        <p>ส่งมอบน้องเรียบร้อยแล้วใช่ไหม?</p>
        <button class="button button-peach" data-request-id="${id}" data-status="completed">ยืนยันการส่งมอบ</button>
      </details>`;
        }
        return '';
    }
    const requestMarkup = {};
    function renderRequests(data) {
        const rows = [...data.outgoing, ...data.incoming];
        document.getElementById('total-requests').textContent = rows.length;
        document.getElementById('pending-requests').textContent = rows.filter(r => r.status === 'pending').length;
        document.getElementById('replied-requests').textContent = rows.filter(r => r.status !== 'pending').length;
        for (const direction of ['outgoing', 'incoming']) {
            const incoming = direction === 'incoming';
            const markup = data[direction].map(r => `<article class="request-item">
        <img src="/api/dogs/${escape(r.dog_id)}/photo" alt="${escape(r.dog_name)}">
        <div class="request-copy"><h3>${escape(r.dog_name)}</h3>
          <p>${incoming ? 'ผู้ขอรับเลี้ยง: ' + escape(r.applicant_name) : 'ส่งคำขอแล้ว'} · ${new Date(r.created_at).toLocaleDateString('th-TH')}</p>
          <span class="request-status ${r.status === 'pending' ? 'reviewing' : 'replied'}" data-request-status="${r.status}">${statuses[r.status]}</span>
        </div>
        <div class="request-actions">${incoming ? requestActions(r) : ''}<a href="#detail/${escape(r.dog_id)}">ดูน้องหมา →</a></div>
      </article>`).join('') || '<p>ยังไม่มีคำขอ</p>';
            if (markup !== requestMarkup[direction]) {
                document.querySelector('#' + direction + '-requests').innerHTML = markup;
                requestMarkup[direction] = markup;
            }
        }
    }
    let requestRefreshVersion = 0;
    async function refreshRequestMenu(reportError = false) {
        const version = ++requestRefreshVersion;
        if (!state.user) {
            updateRequestBadges(0);
            renderRequests({ incoming: [], outgoing: [] });
            return;
        }
        const onRequests = state.page === 'requests';
        try {
            const data = await api(onRequests ? '/requests' : '/requests/pending-count');
            if (version !== requestRefreshVersion)
                return;
            if (onRequests) {
                renderRequests(data);
                updateRequestBadges(data.incoming.filter(r => r.status === 'pending').length);
            }
            else
                updateRequestBadges(data.count);
        }
        catch (error) {
            if (reportError && version === requestRefreshVersion)
                notice(error.message);
        }
    }
    // -----Frontend: แชทกับผู้ดูแลจริง อัปเดตข้อความทุก 3 วินาที-----
    function resetChat(id = null) {
        state.conversation = id;
        state.lastMessage = 0;
        document.getElementById('chat-messages').replaceChildren();
        document.getElementById('message-input').value = '';
        document.getElementById('message-input').disabled = !id;
        document.querySelector('#chat-form button').disabled = !id;
        document.getElementById('chat-title').textContent = 'เลือกบทสนทนา';
        document.getElementById('chat-status').textContent = '';
    }
    async function refreshChat() {
        if (state.loadingChat || state.page !== 'chat' || !state.user)
            return;
        state.loadingChat = true;
        const version = state.routeVersion, id = state.conversation;
        try {
            const data = await api('/conversations');
            if (version !== state.routeVersion)
                return;
            document.getElementById('conversation-list').innerHTML = data.conversations.map(c => `<button class="conversation ${c.id === id ? 'active' : ''}" data-conversation="${escape(c.id)}">${escape(c.other_name)}<small>น้อง${escape(c.dog_name)}</small><small>${escape((c.last_message || 'ยังไม่มีข้อความ').slice(0, 70))}</small></button>`).join('') || '<p>ยังไม่มีบทสนทนา</p>';
            if (!id)
                return;
            const conversation = data.conversations.find(c => c.id === id);
            if (!conversation) {
                resetChat();
                throw new Error('ไม่พบบทสนทนาที่เลือก');
            }
            document.getElementById('chat-title').textContent = `${conversation.other_name} · น้อง${conversation.dog_name}`;
            const result = await api('/conversations/' + encodeURIComponent(id) + '/messages?after=' + state.lastMessage);
            if (version !== state.routeVersion || id !== state.conversation)
                return;
            const panel = document.getElementById('chat-messages'), atBottom = panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 60;
            for (const m of result.messages) {
                const article = document.createElement('article');
                article.className = 'message' + (m.sender_id === state.user.id ? ' mine' : '');
                const p = document.createElement('p');
                p.textContent = m.body;
                const time = document.createElement('small');
                time.textContent = new Date(m.created_at).toLocaleString('th-TH');
                article.append(p, time);
                panel.append(article);
                state.lastMessage = m.id;
            }
            if (atBottom)
                panel.scrollTop = panel.scrollHeight;
            document.getElementById('chat-status').textContent = '';
        }
        catch (error) {
            if (version === state.routeVersion)
                document.getElementById('chat-status').textContent = error.message;
        }
        finally {
            state.loadingChat = false;
        }
    }
    document.getElementById('chat-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = document.getElementById('message-input'), button = document.querySelector('#chat-form button'), id = state.conversation, body = input.value.trim();
        if (!id || !body || button.disabled)
            return;
        button.disabled = true;
        input.disabled = true;
        try {
            await api('/conversations/' + encodeURIComponent(id) + '/messages', { method: 'POST', body: { body } });
            if (id === state.conversation) {
                input.value = '';
                await refreshChat();
            }
        }
        catch (error) {
            document.getElementById('chat-status').textContent = error.message;
        }
        finally {
            if (id === state.conversation) {
                button.disabled = false;
                input.disabled = false;
                input.focus();
            }
        }
    });
    setInterval(() => {
        if (!document.hidden)
            refreshChat();
    }, 3000);
    setInterval(() => {
        if (!document.hidden)
            refreshRequestMenu();
    }, 10000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            refreshChat();
            refreshRequestMenu();
        }
    });
    // -----Frontend: ปุ่มทำงานร่วมทุกหน้า-----
    document.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-favorite],[data-logout],[data-request],[data-chat-dog],[data-conversation],[data-request-id]');
        if (!button)
            return;
        event.preventDefault();
        if (button.dataset.busy)
            return;
        button.dataset.busy = '1';
        try {
            if (button.hasAttribute('data-favorite'))
                await toggleFavorite(button.dataset.favorite);
            else if (button.hasAttribute('data-logout')) {
                await api('/logout', { method: 'POST', body: {} });
                state.user = null;
                refreshRequestMenu();
                state.favorites.clear();
                nextRoute = '';
                resetChat();
                renderAccounts();
                updateHearts();
                location.hash = 'home';
                notice('ออกจากระบบแล้ว');
            }
            else if (button.dataset.request && needLogin()) {
                await api('/requests', { method: 'POST', body: { dog_id: button.dataset.request } });
                notice('ส่งคำขอรับเลี้ยงแล้ว');
                location.hash = 'requests';
            }
            else if (button.dataset.chatDog && needLogin()) {
                const data = await api('/conversations', { method: 'POST', body: { dog_id: button.dataset.chatDog } });
                location.hash = 'chat/' + data.conversation.id;
            }
            else if (button.dataset.conversation)
                location.hash = 'chat/' + button.dataset.conversation;
            else if (button.dataset.requestId) {
                const status = button.dataset.status;
                await api('/requests/' + button.dataset.requestId, { method: 'PATCH', body: { status } });
                await refreshRequestMenu(true);
                notice(status === 'completed' ? 'ยืนยันการส่งมอบแล้ว' : 'อัปเดตคำขอแล้ว');
            }
        }
        catch (error) {
            notice(error.message);
        }
        finally {
            delete button.dataset.busy;
        }
    });
    // -----Frontend: เปลี่ยนหน้าใน HTML เดียว โดยใช้คลาสและดีไซน์เดิม-----
    async function route() {
        const version = ++state.routeVersion;
        const [path, query = ''] = (location.hash.slice(1) || 'home').split('?'), [name, id] = path.split('/');
        const page = ['home', 'dogs', 'favorites', 'adopt', 'login', 'signup', 'forgot', 'requests', 'detail', 'profile', 'chat'].includes(name) ? name : 'home';
        if ((['adopt', 'favorites', 'requests', 'chat'].includes(page) || (page === 'profile' && !id)) && !needLogin())
            return;
        state.page = page;
        refreshRequestMenu(page === 'requests');
        const visible = ['login', 'signup', 'forgot'].includes(page) ? 'auth' : page === 'favorites' ? 'dogs' : page;
        Array.from(document.querySelectorAll('[data-page]')).forEach(el => el.hidden = el.dataset.page !== visible);
        document.body.className = page === 'home' ? 'home-page' : visible === 'auth' ? 'auth-page' : '';
        Array.from(document.querySelectorAll('[data-page] nav a')).forEach(a => a.classList.toggle('active', a.hash === '#' + page));
        document.title = ({
            home: 'เพื่อนใหม่ เริ่มได้ที่นี่', dogs: 'ค้นหาน้องหมา', favorites: 'รายการโปรด', adopt: 'หาบ้านให้น้องหมา', login: 'เข้าสู่ระบบ', signup: 'สมัครสมาชิก', forgot: 'ลืมรหัสผ่าน', requests: 'คำขอของฉัน', detail: 'รายละเอียดน้องหมา', profile: 'โปรไฟล์', chat: 'ห้องแชท'
        }[page]) + ' — JERNONG';
        window.scrollTo(0, 0);
        try {
            if (visible === 'auth')
                showAuth(page);
            if (visible === 'dogs') {
                const breed = new URLSearchParams(query).get('breed');
                if (breed)
                    document.getElementById('search-name').value = breed;
                if (state.page === 'favorites')
                    await loadFavorites();
                await loadDogs();
                if (version === state.routeVersion)
                    renderDogs();
            }
            if (page === 'detail') {
                await loadDogs();
                if (version === state.routeVersion)
                    renderDetail(id);
            }
            if (page === 'profile')
                await renderProfile(id || state.user.id, version);
            if (page === 'chat') {
                if (id !== state.conversation)
                    resetChat(id || null);
                await refreshChat();
            }
        }
        catch (error) {
            notice(error.message);
        }
    }
    // -----Frontend: เปิดเว็บไซต์และโหลดบัญชีจาก session ของ backend-----
    try {
        state.user = (await api('/me')).user;
        await Promise.all([loadDogs(), loadFavorites()]);
    }
    catch (error) {
        state.dogs = [...samples];
        notice(error.message);
    }
    renderAccounts();
    renderDogs();
    window.addEventListener('hashchange', route);
    await route();
}
