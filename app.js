/* -----JERNONG: Browser JavaScript (Frontend)----- */
// -----Frontend: ตัวช่วยเรียก backend และสถานะของเว็บไซต์-----
async function startBrowser() {
    // เริ่มระบบหน้าเว็บ: เตรียมข้อมูลที่ใช้ร่วมกัน ผูกปุ่ม/ฟอร์ม แล้วเลือกหน้าตาม URL
    // escape แปลงอักขระพิเศษก่อนนำข้อความจากผู้ใช้ไปใส่ใน HTML
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
    const state = {
        // เก็บข้อมูลชั่วคราวของหน้าเว็บ; ข้อมูลจริงของบัญชีและประกาศอยู่ที่ backend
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
    // -----นิสัยน้องหมา: ใช้รายการเดียวกันในหน้าลงประกาศ หน้าค้นหา และหน้ารายละเอียด-----
    const traitLabels = {
        playful: 'ขี้เล่น', affectionate: 'ขี้อ้อน', calm: 'ใจเย็น', people: 'ชอบอยู่กับคน',
        independent: 'อยู่ตามลำพังได้', active: 'ชอบออกกำลังกาย', small_space: 'ปรับตัวกับพื้นที่จำกัดได้',
        quiet: 'เห่าน้อย', children: 'เข้ากับเด็กได้', pets: 'เข้ากับสัตว์ตัวอื่นได้'
    };
    for (const [trait, labelText] of Object.entries(traitLabels)) {
        for (const [containerId, name] of [['filter-traits', 'trait'], ['post-traits', 'traits']]) {
            const label = document.createElement('label');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.name = name;
            checkbox.value = trait;
            label.append(checkbox, ' ' + labelText);
            document.getElementById(containerId).append(label);
        }
    }
    function dogTraits(dog) {
        // แปลงรายการนิสัยเป็น Set เพื่อเช็กตัวเลือกในหน้าค้นหาได้ง่าย
        return new Set(dog.traits || []);
    }
    function adoptionLabel(dog) {
        // แยกสถานะระหว่างส่งมอบบ้านแล้วกับตอบรับคำขอแต่ยังไม่ส่งมอบ
        return dog.has_home ? 'น้องได้บ้านแล้ว' : 'ตอบรับคำขอแล้ว';
    }
    function age(months) {
        // ฐานข้อมูลเก็บอายุเป็นเดือน แล้วแปลงเป็นคำที่อ่านง่ายบนหน้าเว็บ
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
        // แสดงข้อความแจ้งเตือนชั่วคราว และเริ่มนับเวลาปิดข้อความใหม่ทุกครั้ง
        document.getElementById('app-status').textContent = message;
        document.getElementById('app-status').hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => document.getElementById('app-status').hidden = true, 6000);
    }
    async function api(path, options = {}) {
        // ส่งคำขอแบบ JSON ไปที่ /api; cookie ของ session ถูกส่งไปด้วย
        let response;
        try {
            response = await fetch('/api' + path, {
                credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers }, body: options.body === undefined ? undefined : JSON.stringify(options.body)
            });
        }
        catch {
            throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาเปิด node app.js และเข้าเว็บผ่าน http://localhost:3107');
        }
        let data;
        try {
            data = await response.json();
        }
        catch {
            throw new Error('กรุณาเปิดเว็บผ่านเซิร์ฟเวอร์ node app.js');
        }
        if (!response.ok) {
            // ถ้า backend ตอบเป็นข้อผิดพลาด ให้ส่งข้อความกลับไปยังฟอร์มหรือปุ่มที่เรียกใช้
            const error = new Error(data.error || 'ทำรายการไม่สำเร็จ');
            error.status = response.status;
            throw error;
        }
        return data;
    }
    function needLogin() {
        // หน้าที่ต้องใช้บัญชีจะจำหน้าปัจจุบันไว้ แล้วพาไปล็อกอินก่อน
        if (state.user)
            return true;
        nextRoute = location.hash;
        location.hash = 'login';
        notice('กรุณาเข้าสู่ระบบก่อน');
        return false;
    }
    function bindForm(selector, callback) {
        // ใช้ตัวจัดการเดียวกันกับหลายฟอร์ม: กันรีเฟรช ปิดปุ่มระหว่างส่ง และแสดงข้อผิดพลาด
        const form = document.querySelector(selector);
        form.addEventListener('submit', async (event) => {
            // callback ของแต่ละฟอร์มเป็นตัวกำหนดว่าจะส่งข้อมูลอะไรไป backend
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
    // -----Frontend: โหลดประกาศน้องหมาจริงจาก backend-----
    async function loadDogs() {
        // อ่านประกาศล่าสุดจาก backend มาเก็บใน state แล้วอัปเดตการ์ดหมาหน้าแรก
        const data = await api('/dogs');
        state.dogs = data.dogs;
        renderFeatured();
    }
    async function loadFavorites() {
        // รายการโปรดผูกกับบัญชี; ถ้ายังไม่ล็อกอินให้ใช้รายการว่าง
        state.favorites = new Set(state.user ? (await api('/favorites')).ids : []);
        updateHearts();
    }
    function updateHearts() {
        // เปลี่ยนรูปหัวใจและตัวเลขรายการโปรดให้ตรงกับข้อมูลใน state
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
        // ส่ง PUT เพื่อบันทึก หรือ DELETE เพื่อเอาออก แล้วอัปเดตหน้าจอ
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
        // ทุกหน้ามีส่วนหัวของตัวเอง จึงอัปเดตชื่อบัญชี/ปุ่มออกจากระบบทุกส่วนพร้อมกัน
        accountContainers.forEach((el, i) => {
            el.innerHTML = state.user ? `<a class="account-name" href="#profile/${encodeURIComponent(state.user.id)}" title="ดูโปรไฟล์ของฉัน">${escape(state.user.name)}</a><a href="#home" data-logout>LOG OUT</a>` : originalAccounts[i];
        });
    }
    // -----Frontend: อัปเดตบัญชีเมื่อมีการล็อกอินหรือออกจากระบบในแท็บอื่น-----
    async function syncUser() {
        // ถาม backend ว่า cookie ปัจจุบันเป็นบัญชีใด เผื่อมีการล็อกอินในแท็บอื่น
        const user = (await api('/me')).user;
        if (user?.id === state.user?.id)
            return;
        state.user = user;
        renderAccounts();
        await loadFavorites();
        resetChat();
    }
    function showAuth(mode) {
        // แสดงเฉพาะฟอร์มล็อกอิน สมัครสมาชิก หรือข้อความลืมรหัสผ่านตามหน้าที่เลือก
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
            // ตรวจข้อมูลสมัครสมาชิก แล้วส่งฟอร์มไปยัง API ที่ตรงกับชื่อหน้า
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
            // ล็อกอินสำเร็จแล้วกลับไปหน้าที่ผู้ใช้พยายามเปิดก่อนหน้า
            nextRoute = '';
            location.hash = destination;
            notice('เข้าสู่ระบบแล้ว ยินดีต้อนรับ ' + state.user.name);
        });
    bindForm('#forgot-form', async () => {
        throw new Error('ยังไม่มีบริการส่งอีเมลรีเซ็ตรหัสผ่าน กรุณาติดต่อผู้ดูแลเว็บไซต์');
    });
    // -----Frontend: ค้นหา กรอง เรียงลำดับ และรายการโปรด-----
    function renderDogs() {
        // อ่านค่าค้นหาและตัวกรองจากฟอร์ม แล้วคัดประกาศจาก state.dogs
        const query = document.getElementById('search-name').value.trim().toLocaleLowerCase('th'), sex = document.getElementById('filter-sex').value, selectedAge = document.getElementById('filter-age').value;
        const selectedSizes = Array.from(document.querySelectorAll('.filters input[name="size"]:checked')).map(el => el.value), traits = Array.from(document.querySelectorAll('.filters input[name="trait"]:checked')).map(el => el.value);
        const ready = Boolean(document.querySelector('.filters input[name="status"]:checked'));
        const dogs = state.dogs.filter(d => (!query || `${d.name} ${d.breed} ${d.keywords || ''}`.toLocaleLowerCase('th').includes(query))
            && (sex === 'all' || d.sex === sex) && (selectedAge === 'all' || (d.months < 12 ? 'puppy' : d.months <= 60 ? 'adult' : 'senior') === selectedAge)
            && (!selectedSizes.length || selectedSizes.includes(d.size)) && traits.every(t => dogTraits(d).has(t)) && (!ready || d.ready)
            && (state.page !== 'favorites' || state.favorites.has(d.id)));
        const sort = document.getElementById('sort-order').value;
        // เรียงตามชื่อ อายุ หรือวันลงประกาศ ก่อนสร้างการ์ดหมาในหน้าเว็บ
        dogs.sort(function (firstDog, secondDog) {
            if (sort === 'name') {
                return firstDog.name.localeCompare(secondDog.name, 'th');
            }
            if (sort === 'age') {
                return firstDog.months - secondDog.months;
            }
            return secondDog.created_at - firstDog.created_at;
        });
        document.getElementById('dog-grid').innerHTML = dogs.slice(0, visibleLimit).map(d => `<article class="dog-card"><div class="dog-image"><a href="#detail/${encodeURIComponent(d.id)}" aria-label="ดูข้อมูล ${escape(d.name)}"><img src="${escape(d.photo)}" alt="${escape(d.name)}" loading="lazy"></a><span class="ear ear-left"></span><span class="ear ear-right"></span><button class="heart" type="button" data-favorite="${escape(d.id)}" aria-label="บันทึก ${escape(d.name)} ในรายการโปรด">♡</button></div><div class="dog-info"><h3><a href="#detail/${encodeURIComponent(d.id)}">${escape(d.name)}</a></h3><p>${escape(d.breed)} · ${sexes[d.sex]} · ${age(d.months)}</p>${d.owner_name ? `<p>โดย <a class="profile-link" href="#profile/${encodeURIComponent(d.owner_id)}">${escape(d.owner_name)}</a></p>` : ''}<span class="dog-size">${sizes[d.size]}</span>${!d.ready ? `<p>${adoptionLabel(d)}</p>` : ''}</div></article>`).join('');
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
        // คืนค่าตัวกรองทั้งหมดเป็นค่าเริ่มต้น แล้วแสดงรายการหมาใหม่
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
        // เพิ่มจำนวนการ์ดที่แสดงครั้งละ 11 โดยยังใช้ผลค้นหาเดิม
        visibleLimit += 11;
        renderDogs();
    });
    // -----Frontend: หน้าแรกและการ์ดหมาแนะนำ คงโครงสร้างเดิม-----
    let featuredDogId = null;
    function renderFeatured(step = 0) {
        // ใช้หมาที่ backend ระบุว่า ready เท่านั้น; step คือ -1/1 เมื่อกดลูกศร
        const readyDogs = state.dogs.filter(dog => dog.ready);
        const feature = document.querySelector('.feature');
        feature.hidden = readyDogs.length === 0;
        if (!readyDogs.length)
            return;
        const currentIndex = Math.max(0, readyDogs.findIndex(dog => dog.id === featuredDogId));
        const nextIndex = (currentIndex + step + readyDogs.length) % readyDogs.length;
        // เลือกหมาตัวถัดไปแบบวนกลับต้นรายการ และผูกลิงก์ไปหน้ารายละเอียดของ ID นั้น
        const dog = readyDogs[nextIndex];
        featuredDogId = dog.id;
        document.getElementById('feature-name').textContent = dog.name;
        document.getElementById('feature-sex').textContent = sexes[dog.sex];
        document.getElementById('feature-age').textContent = age(dog.months);
        document.getElementById('feature-size').textContent = sizes[dog.size];
        document.getElementById('feature-image').src = dog.photo;
        document.getElementById('feature-image').alt = dog.name;
        document.getElementById('feature-link').href = '#detail/' + encodeURIComponent(dog.id);
        document.getElementById('feature-link').setAttribute('aria-label', 'ดูข้อมูล ' + dog.name);
        document.querySelector('.like').dataset.favorite = dog.id;
        updateHearts();
    }
    document.querySelector('.prev').addEventListener('click', () => renderFeatured(-1));
    document.querySelector('.next').addEventListener('click', () => renderFeatured(1));
    renderFeatured();
    // -----Frontend: ลงประกาศหาบ้านและอัปโหลดรูป-----
    // รายการสายพันธุ์ที่เลือกได้ตอนลงประกาศ; สายพันธุ์อื่นกรอกเองได้
    const breedSelect = document.getElementById('dog-breed');
    const customBreed = document.getElementById('dog-breed-other');
    const otherBreedOption = breedSelect.querySelector('option[value="other"]');
    document.querySelectorAll('.breed-grid .breed').forEach(link => {
        const breed = new URLSearchParams(link.hash.split('?')[1] || '').get('breed');
        if (breed)
            breedSelect.insertBefore(new Option(link.querySelector('span').textContent.trim(), breed), otherBreedOption);
    });
    function toggleCustomBreed() {
        // ถ้าเลือก “อื่น ๆ” จึงเปิดช่องให้กรอกสายพันธุ์เองและบังคับกรอก
        const isOther = breedSelect.value === 'other';
        customBreed.hidden = !isOther;
        customBreed.required = isOther;
        if (!isOther) customBreed.value = '';
    }
    breedSelect.addEventListener('change', toggleCustomBreed);
    document.getElementById('dog-photo').addEventListener('change', () => {
        // อ่านไฟล์จากช่องเลือกรูป ตรวจชนิด/ขนาด แล้วแสดงตัวอย่างก่อนส่งฟอร์ม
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
        // FormData มาจากช่องใน #adopt-form; ส่ง POST /api/dogs ไป server.js เพื่อบันทึกประกาศ
        if (!needLogin())
            return;
        if (breedSelect.value === 'other') {
            const breed = customBreed.value.trim();
            if (!breed) throw new Error('กรุณากรอกสายพันธุ์น้องหมา');
            data.set('breed', breed);
        }
        const file = document.getElementById('dog-photo').files[0];
        if (!file)
            throw new Error('กรุณาเลือกรูปน้องหมา');
        const photo = await new Promise((resolve, reject) => {
            // FileReader แปลงไฟล์รูปเป็น Data URL เพื่อแนบไปใน JSON; backend จะบันทึกเป็นไฟล์รูป
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('อ่านรูปไม่สำเร็จ'));
            reader.readAsDataURL(file);
        });
        const body = {
            ...Object.fromEntries(data), months: Number(data.get('months')), consent: data.get('consent') === 'on', traits: data.getAll('traits'), photo
        };
        const result = await api('/dogs', { method: 'POST', body });
        // backend ตอบ ID ประกาศกลับมา จึงโหลดรายการใหม่และพาไปหน้ารายละเอียดตัวที่เพิ่งลง
        await loadDogs();
        featuredDogId = result.id;
        renderFeatured();
        form.reset();
        toggleCustomBreed();
        document.getElementById('photo-preview').hidden = true;
        form.querySelector('.form-message').textContent = '';
        location.hash = 'detail/' + result.id;
        notice('ลงประกาศหาบ้านให้น้องแล้ว 🐶');
    });
    // -----Frontend: รายละเอียดน้องหมา ส่งคำขอ และเริ่มบทสนทนา-----
    function renderDetail(id) {
        // id มาจาก #detail/<id>; ค้นหมาที่โหลดจาก GET /api/dogs แล้วแสดงข้อมูลจริง
        const dog = state.dogs.find(d => d.id === id), container = document.getElementById('dog-detail');
        if (!dog) {
            container.innerHTML = '<p>ไม่พบประกาศนี้ <a href="#dogs">กลับไปค้นหาน้องหมา</a></p>';
            return;
        }
        const owned = state.user?.id === dog.owner_id;
        // เจ้าของเห็นลิงก์ดูคำขอ ส่วนคนอื่นส่งคำขอ/เริ่มแชทได้เมื่อกดปุ่ม
        const requestAction = dog.ready ? `<button class="button button-peach detail-request" data-request="${escape(dog.id)}">ส่งคำขอรับเลี้ยง</button>` : '';
        const adoptionStatus = !dog.ready ? `<p>${adoptionLabel(dog)}</p>` : '';
        const traits = [...dogTraits(dog)].filter(trait => traitLabels[trait]).map(trait => escape(traitLabels[trait]));
        container.innerHTML = `
            <a class="detail-close" href="#dogs" aria-label="กลับหน้าค้นหา">×</a>
            <div class="detail-media">
                <img class="detail-photo" src="${escape(dog.photo)}" alt="${escape(dog.name)}">
                ${owned ? '<a class="button button-peach detail-request" href="#requests">ดูคำขอรับเลี้ยง</a>' : requestAction}
            </div>
            <div class="detail-copy">
                <h2>${escape(dog.name)}</h2>
                <div class="detail-information">
                    <p>${escape(dog.breed)} · ${sexes[dog.sex]} · ${age(dog.months)} · ${sizes[dog.size]}</p>
                    <p>จังหวัด: ${escape(dog.location)}</p>
                    ${traits.length ? `<p>นิสัย: ${traits.join(' · ')}</p>` : ''}
                    <p>${escape(dog.description)}</p>
                    ${adoptionStatus}
                </div>
                <div class="detail-actions">
                    <button class="button button-peach" data-favorite="${escape(dog.id)}" aria-label="บันทึกในรายการโปรด">♡</button>
                    ${owned ? '' : `<button class="button button-peach" data-chat-dog="${escape(dog.id)}">แชทกับผู้ดูแล</button>`}
                </div>
                ${dog.owner_name ? `<p class="detail-owner">ผู้ดูแล <a class="profile-link" href="#profile/${encodeURIComponent(dog.owner_id)}">${escape(dog.owner_name)}</a></p>` : ''}
            </div>`;
        updateHearts();
    }
    async function renderProfile(id, version) {
        // ขอ GET /api/profiles/<id> เพื่ออ่านชื่อเจ้าของและประกาศของเขาจาก backend
        const overview = document.getElementById('profile-overview'), posts = document.getElementById('profile-posts');
        overview.hidden = true;
        posts.replaceChildren();
        document.getElementById('profile-status').textContent = 'กำลังโหลดโปรไฟล์…';
        try {
            const { profile, dogs } = await api('/profiles/' + encodeURIComponent(id));
            // ถ้าผู้ใช้เปลี่ยนหน้าไประหว่างรอข้อมูล จะไม่วาดผลของหน้าเก่าทับหน้าใหม่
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
        // count มาจาก GET /api/requests/pending-count หรือรายการคำขอที่โหลดมา
        for (const badge of requestBadges) {
            badge.hidden = count === 0;
            badge.textContent = count;
            badge.setAttribute('aria-label', `${count} คำขอรอพิจารณา`);
        }
    }
    function requestActions(request) {
        // คืน HTML ปุ่มที่เจ้าของประกาศกดได้ตามสถานะคำขอแต่ละรายการ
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
        // data มาจาก GET /api/requests: outgoing คือคำขอที่เราส่ง, incoming คือคำขอที่ได้รับ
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
        // ขณะอยู่หน้าคำขอ โหลดรายการเต็ม; หน้าอื่นโหลดเฉพาะตัวเลขคำขอค้างพิจารณา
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
        // เลือก/ยกเลิกห้องแชทและล้างข้อความเก่า ก่อนโหลดข้อความของห้องใหม่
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
        // GET /api/conversations อ่านรายชื่อห้อง แล้ว GET /messages?after=<id> เอาเฉพาะข้อความใหม่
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
            // routeVersion กันผลลัพธ์จากห้อง/หน้าเก่ามาแสดงหลังผู้ใช้เปลี่ยนหน้า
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
        // อ่านข้อความจาก #message-input แล้ว POST ไป backend; ส่งสำเร็จค่อยล้างช่องพิมพ์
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
        // ถ้าหน้าเว็บยังเปิดอยู่ ให้ดึงข้อความใหม่ทุก 3 วินาที
        if (!document.hidden)
            refreshChat();
    }, 3000);
    setInterval(() => {
        // อัปเดตป้ายจำนวนคำขอรอพิจารณาทุก 10 วินาที
        if (!document.hidden)
            refreshRequestMenu();
    }, 10000);
    document.addEventListener('visibilitychange', () => {
        // กลับมาที่แท็บนี้แล้วดึงแชทกับคำขอใหม่ทันที
        if (!document.hidden) {
            refreshChat();
            refreshRequestMenu();
        }
    });
    // -----Frontend: ปุ่มทำงานร่วมทุกหน้า-----
    document.addEventListener('click', async (event) => {
        // จับปุ่มที่สร้างจากข้อมูลทีหลังด้วย data-* แล้วส่งคำขอตามชนิดปุ่ม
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
                // POST /api/requests ให้ backend บันทึกคำขอของผู้ใช้ต่อหมาตัวนี้
                await api('/requests', { method: 'POST', body: { dog_id: button.dataset.request } });
                notice('ส่งคำขอรับเลี้ยงแล้ว');
                location.hash = 'requests';
            }
            else if (button.dataset.chatDog && needLogin()) {
                // POST /api/conversations คืน ID ห้องเดิมหรือสร้างห้องใหม่กับเจ้าของหมา
                const data = await api('/conversations', { method: 'POST', body: { dog_id: button.dataset.chatDog } });
                location.hash = 'chat/' + data.conversation.id;
            }
            else if (button.dataset.conversation)
                location.hash = 'chat/' + button.dataset.conversation;
            else if (button.dataset.requestId) {
                // เจ้าของกดตอบรับ/ปฏิเสธ/ส่งมอบ ส่ง PATCH ไปอัปเดตสถานะใน SQLite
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
    // -----Frontend: แอนิเมชันเลื่อนขึ้นแบบ modal sheet เมื่อกดเมนู navigation-----
    let animateNavigation = false;
    document.addEventListener('click', event => {
        // กดลิงก์เมนูหลักแล้วจำไว้ เพื่อใส่แอนิเมชันตอนเปลี่ยนหน้า
        const link = event.target.closest('[data-page] nav a[href^="#"]');
        if (link && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && link.hash !== location.hash)
            animateNavigation = true;
    });
    document.addEventListener('animationend', event => {
        // เมื่อแอนิเมชันจบ เอาคลาสออกเพื่อให้รอบถัดไปเริ่มใหม่ได้
        if (event.animationName === 'navigationSheetIn')
            event.target.classList.remove('nav-sheet-enter');
    });
    // -----Frontend: เปลี่ยนหน้าใน HTML เดียว โดยใช้คลาสและดีไซน์เดิม-----
    async function route() {
        // อ่าน hash เช่น #dogs?breed=Beagle หรือ #detail/<id> เพื่อเลือกหน้าที่แสดงใน HTML เดียว
        const version = ++state.routeVersion;
        const [path, query = ''] = (location.hash.slice(1) || 'home').split('?'), [name, id] = path.split('/');
        const page = ['home', 'dogs', 'favorites', 'adopt', 'login', 'signup', 'forgot', 'requests', 'detail', 'profile', 'chat'].includes(name) ? name : 'home';
        try {
            await syncUser();
        }
        catch (error) {
            notice(error.message);
            return;
        }
        if (version !== state.routeVersion)
            return;
        if ((['adopt', 'favorites', 'requests', 'chat'].includes(page) || (page === 'profile' && !id)) && !needLogin())
            return;
        // ซ่อนหน้าอื่น อัปเดตเมนู/ชื่อแท็บ และโหลดข้อมูลเฉพาะหน้าที่กำลังเปิด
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
        document.querySelectorAll('[data-page] > main.nav-sheet-enter').forEach(main => main.classList.remove('nav-sheet-enter'));
        if (animateNavigation) {
            const main = document.querySelector(`[data-page="${visible}"] > main`);
            if (main) {
                // หน้า favorites กับ dogs ใช้ main เดียวกัน จึงเริ่มแอนิเมชันใหม่ทุกครั้งที่สลับหน้า
                void main.offsetWidth;
                main.classList.add('nav-sheet-enter');
            }
            animateNavigation = false;
        }
        try {
            if (page === 'home')
                await loadDogs();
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
        // เปิดเว็บครั้งแรก: ตรวจ session จาก /api/me แล้วโหลดประกาศกับรายการโปรด
        state.user = (await api('/me')).user;
        await Promise.all([loadDogs(), loadFavorites()]);
    }
    catch (error) {
        state.dogs = [];
        notice(error.message);
    }
    renderAccounts();
    renderDogs();
    window.addEventListener('hashchange', route);
    window.addEventListener('focus', () => {
        // กลับมาที่หน้าคำขอแล้วโหลดใหม่ เผื่อมีคนตอบรับระหว่างสลับหน้าต่าง
        if (state.page === 'requests')
            route();
    });
    await route();
}

window.addEventListener('DOMContentLoaded', startBrowser);
