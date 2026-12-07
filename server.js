/* -----JERNONG: Node.js Backend and database----- */
// -----Backend: เซิร์ฟเวอร์ ฐานข้อมูล และการตรวจข้อมูล-----
async function startServer() {
    const http = require('node:http');
    const fs = require('node:fs');
    const fsPromises = require('node:fs/promises');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const { promisify } = require('node:util');
    const scrypt = promisify(crypto.scrypt);
    const { DatabaseSync } = require('node:sqlite');
    const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
    // Save uploaded photos as files; SQLite keeps only their relative paths.
    const dogPhotosDirectory = path.join(__dirname, 'uploads', 'dogs');
    fs.mkdirSync(dataDirectory, { recursive: true });
    fs.mkdirSync(dogPhotosDirectory, { recursive: true });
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
            fail(400, 'Please select a JPEG, PNG, or WebP image');
        const bytes = Buffer.from(match[2], 'base64');
        const valid = match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
        if (!valid || !bytes.length || bytes.length > 3 * 1024 * 1024)
            fail(400, 'Image is invalid or larger than 3 MB');
        const extension = match[1] === 'jpeg' ? 'jpg' : match[1];
        return { bytes, extension, contentType: 'image/' + match[1] };
    }
    async function saveDogPhoto(id, photo) {
        const fileName = id + '.' + photo.extension;
        await fsPromises.writeFile(path.join(dogPhotosDirectory, fileName), photo.bytes);
        return 'uploads/dogs/' + fileName;
    }
    // Move existing Base64 photos out of SQLite when the server starts.
    async function migrateLegacyPhotos() {
        const oldPhotos = all("SELECT id,photo FROM dogs WHERE photo LIKE 'data:image/%'");
        for (const oldPhoto of oldPhotos) {
            const photo = photoField(oldPhoto.photo);
            const photoPath = await saveDogPhoto(oldPhoto.id, photo);
            run('UPDATE dogs SET photo=? WHERE id=?', photoPath, oldPhoto.id);
        }
    }
    function dogRecord(id) {
        if (typeof id !== 'string')
            fail(400, 'รหัสประกาศไม่ถูกต้อง');
        const dog = get('SELECT * FROM dogs WHERE id=?', id);
        if (!dog)
            fail(404, 'ไม่พบประกาศน้องหมา');
        return dog;
    }
    await migrateLegacyPhotos();
    function memberConversation(id, user) {
        const row = get('SELECT c.*,d.owner_id,d.name AS dog_name FROM conversations c JOIN dogs d ON d.id=c.dog_id WHERE c.id=?', id);
        if (!row || ![row.owner_id, row.visitor_id].includes(user.id))
            fail(404, 'ไม่พบบทสนทนา');
        return row;
    }
    const dogSelect = 'SELECT d.id,d.owner_id,d.name,d.breed,d.sex,d.months,d.size,d.location,d.description,d.created_at,u.name AS owner_name FROM dogs d JOIN users u ON u.id=d.owner_id';
    const allowedTraits = new Set(['playful', 'affectionate', 'calm', 'people', 'independent', 'active', 'small_space', 'quiet', 'children', 'pets']);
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
            if (route === '/api/dogs' && method === 'GET') {
                return json(res, 200, { dogs: listDogs() });
            }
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
                // Save the photo file first, then store its relative path in the dog row.
                const photoData = photoField(body.photo), id = crypto.randomUUID(), photo = await saveDogPhoto(id, photoData);
                db.exec('BEGIN IMMEDIATE');
                try {
                    run('INSERT INTO dogs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, user.id, name, breed, body.sex, body.months, body.size, location, description, contact, photo, Date.now());
                    for (const trait of new Set(traits))
                        run('INSERT INTO dog_traits VALUES(?,?)', id, trait);
                    db.exec('COMMIT');
                }
                catch (error) {
                    db.exec('ROLLBACK');
                    await fsPromises.unlink(path.join(__dirname, photo)).catch(() => {});
                    throw error;
                }
                return json(res, 201, { id });
            }
            // Return the saved image file when the browser requests a dog's photo.
            let match = route.match(/^\/api\/dogs\/([^/]+)\/photo$/);
            if (match && method === 'GET') {
                const dog = dogRecord(match[1]);
                if (dog.photo.startsWith('data:image/')) {
                    const oldPhoto = photoField(dog.photo);
                    res.writeHead(200, { 'Content-Type': oldPhoto.contentType, 'Cache-Control': 'public,max-age=86400' });
                    return res.end(oldPhoto.bytes);
                }
                const relativePath = dog.photo.replace(/\\/g, '/');
                const photoPrefix = 'uploads/dogs/';
                if (!relativePath.startsWith(photoPrefix) || path.basename(relativePath) !== relativePath.slice(photoPrefix.length))
                    fail(404, 'Image not found');
                const contentType = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(relativePath).toLowerCase()];
                if (!contentType)
                    fail(415, 'Unsupported image type');
                let image;
                try {
                    image = await fsPromises.readFile(path.join(__dirname, relativePath));
                }
                catch {
                    fail(404, 'Image file not found');
                }
                res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'public,max-age=86400' });
                return res.end(image);
            }
            // -----Backend: รายการโปรดผูกกับบัญชีผู้ใช้-----
            if (route === '/api/favorites' && method === 'GET') {
                const user = requireUser(req);
                return json(res, 200, { ids: all('SELECT dog_id FROM favorites WHERE user_id=?', user.id).map(r => r.dog_id) });
            }
            match = route.match(/^\/api\/favorites\/([^/]+)$/);
            if (match && ['PUT', 'DELETE'].includes(method)) {
                const user = requireUser(req), id = match[1];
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
            const localPhotoMatch = route.match(/^\/uploads\/dogs\/([A-Za-z0-9-]+\.(?:jpg|png|webp))$/i);
            if (localPhotoMatch && ['GET', 'HEAD'].includes(method)) {
                const fileName = localPhotoMatch[1];
                const contentType = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(fileName).toLowerCase()];
                if (path.basename(fileName) !== fileName || !contentType)
                    fail(404, 'Image not found');
                let image;
                try {
                    image = await fsPromises.readFile(path.join(dogPhotosDirectory, fileName));
                }
                catch {
                    fail(404, 'Image file not found');
                }
                res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'public,max-age=86400' });
                return res.end(method === 'HEAD' ? undefined : image);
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
    server.listen(Number(process.env.PORT || 3107), process.env.HOST || '0.0.0.0', () => console.log(`JERNONG ready: http://${process.env.HOST || '0.0.0.0'}:${server.address().port}`));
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

startServer().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
