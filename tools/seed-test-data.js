'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERIES_ROOT = path.join(ROOT, '剧集');
const MARKER = '.seed-test-data';

function pad(n, width) {
  return String(n).padStart(width, '0');
}

function epId(n) {
  return 'EP' + pad(n, 3);
}

function sceneId(n) {
  return 'SC' + pad(n, 3);
}

function shotId(n) {
  return 'SHOT-' + pad(n, 2);
}

function checksum(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function fill(text, values) {
  return String(text).replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  );
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(text).replace(/\r\n/g, '\n'), 'utf8');
}

function writeJson(file, value) {
  writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

function isoAt(baseIso, minutesOffset) {
  return new Date(Date.parse(baseIso) + minutesOffset * 60 * 1000).toISOString();
}

const SERIES = [
  {
    name: '雨夜最后一单',
    title: '雨夜最后一单',
    premise: '雨夜，外卖员林默在最后一单里发现收件人已经死了三天，而订单备注仍在实时更新。',
    style: '悬疑推理',
    epSeconds: 36,
    shotSeconds: 6,
    scenes: 6,
    complete: 14,
    incomplete: [],
    modelProfile: 'local-qwen',
    models: { story: 'qwen3.5:4b', image: 'qwen3.5:4b', video: 'qwen3.5:4b' },
    updatedAt: '2026-12-03T10:00:00+08:00',
    hero: 'LIN',
    support: 'ZHOU',
    third: 'CHEN',
    heroCn: '林默',
    supportCn: '周岚',
    thirdCn: '老陈',
    heroAsset: 'IMG-CHAR-LIN',
    propEn: 'SEALED BOX',
    propCn: '密封盒',
    characters: [
      {
        id: 'CHAR-LIN',
        name: 'LIN',
        aliases: ['阿默', '外卖员'],
        role: '主角',
        gender: 'male',
        age: '28',
        build: 'lean',
        hair: 'short black hair',
        wardrobe: 'dark raincoat over a navy courier uniform',
        voice: 'low, quiet, slightly hoarse',
        assetId: 'IMG-CHAR-LIN',
      },
      {
        id: 'CHAR-ZHOU',
        name: 'ZHOU',
        aliases: ['周医生', '岚姐'],
        role: '法医',
        gender: 'female',
        age: '34',
        build: 'slim',
        hair: 'black hair tied back',
        wardrobe: 'grey wool coat and dark trousers',
        voice: 'calm, precise alto',
        assetId: 'IMG-CHAR-ZHOU',
      },
      {
        id: 'CHAR-CHEN',
        name: 'CHEN',
        aliases: ['老陈', '站长'],
        role: '配送站站长',
        gender: 'male',
        age: '46',
        build: 'stocky',
        hair: 'buzz cut with grey temples',
        wardrobe: 'orange delivery-station vest',
        voice: 'raspy, impatient',
        assetId: 'IMG-CHAR-CHEN',
      },
    ],
    assets: [
      { id: 'IMG-CHAR-LIN', kind: 'CHAR', cn: '林默', facts: '28岁男性，精瘦，短黑发，深色雨衣，左眉有一道浅疤', en: 'LIN' },
      { id: 'IMG-CHAR-ZHOU', kind: 'CHAR', cn: '周岚', facts: '34岁女性，清瘦，黑发束起，灰色羊毛大衣', en: 'ZHOU' },
      { id: 'IMG-CHAR-CHEN', kind: 'CHAR', cn: '老陈', facts: '46岁男性，壮实，寸头，橙色配送站马甲', en: 'CHEN' },
      { id: 'IMG-LOC-RAINY-ALLEY', kind: 'LOC', cn: '雨巷', facts: '狭窄老巷，霓虹反光，积水，外墙有旧式排水管', en: 'RAINY ALLEY' },
      { id: 'IMG-PROP-SEALED-BOX', kind: 'PROP', cn: '密封盒', facts: '掌心大小的灰色保温盒，封条上有手写数字 604', en: 'SEALED BOX' },
    ],
    locations: [
      { name: 'RAINY ALLEY', cn: '雨巷', assetId: 'IMG-LOC-RAINY-ALLEY' },
      { name: 'COURIER DEPOT', cn: '配送站', assetId: 'IMG-LOC-COURIER-DEPOT' },
      { name: 'APARTMENT 604', cn: '604 公寓', assetId: 'IMG-LOC-APARTMENT-604' },
      { name: 'MORGUE', cn: '停尸间', assetId: 'IMG-LOC-MORGUE' },
      { name: 'UNDERPASS', cn: '地下通道', assetId: 'IMG-LOC-UNDERPASS' },
    ],
    titles: [
      '雨夜的第一单',
      '604 的备注',
      '盒子里的呼吸',
      '监控盲区',
      '死者的外卖',
      '第二份订单',
      '周岚的证词',
      '雨停之前',
      '站长的账本',
      '最后一公里的真相',
      '订单编号 000',
      '反向追踪',
      '天台上的买家',
      '雨夜之后',
    ],
    clues: ['订单备注', '门缝里的冷气', '监控缺失的 47 秒', '一张死亡证明', '保温盒上的封条', '配送站的旧账本'],
    complications: ['备注的发件人已经死了三天', '监控里出现了第二个林默', '周岚在死者胃里发现了外卖小票', '老陈把最后一单的地址改成了天台'],
    decisions: ['把盒子送去停尸间', '独自回到 604', '调出配送站的全部订单', '在雨停前找到发备注的人'],
    hooks: ['备注是谁发的？', '盒子里为什么有呼吸声？', '第二个林默是谁？', '604 的门为什么从里面锁着？'],
    actions: [
      '{hero}停在巷口，雨水顺着帽檐滴到手机屏幕上。',
      '{hero}用指节敲了三次 604 的门，门内没有脚步声。',
      '{support}戴上手套，把保温盒放进取证袋。',
      '{hero}翻过配送站的卷帘门，手电光扫过一排旧货架。',
      '{support}把死亡证明推到{hero}面前，指尖压着日期。',
      '{hero}发现监控画面里有一个和自己穿着相同雨衣的人。',
    ],
    reactions: [
      '{support}抬眼看他，雨水在伞骨上敲出急促的节拍。',
      '{third}从柜台后走出来，把一张被雨泡软的订单拍在桌上。',
      '{hero}把盒子抱得更紧，封条上的数字被体温焐得发亮。',
      '{support}沉默了两秒，然后指向走廊尽头那扇没有编号的门。',
      '{third}压低声音，说这单不该由{hero}来送。',
    ],
    beats: [
      '手机又震了一下，备注栏里多出一行字：别打开。',
      '楼道灯灭了，只有安全出口的绿光落在两人脸上。',
      '远处传来电梯到达的提示音，但这一层根本没有电梯。',
      '雨声突然停了，巷子里只剩下保温盒里轻微的刮擦声。',
    ],
    linesA: [
      'The recipient of this order died three days ago.',
      'The note is still updating. Dead men do not type.',
      'Are you sure this box came from 604?',
      'The camera is missing a minute — exactly when I arrived.',
      'Chen, who assigned this order?',
      'Do not turn off the light. I need to read the seal.',
    ],
    linesB: [
      'So either someone is collecting for him, or he never died.',
      'I checked the death registry. Name and ID match.',
      'The box is the wrong weight. It is not food.',
      'Either we call the police now, or we go to the morgue.',
      'Someone is using a dead man’s account to lure us here.',
      'We find the second buyer before the rain stops.',
    ],
    finalLines: [
      'Open the door. I want to see who is inside.',
      'This order is not over. The next one just came in.',
      'If I do not take it, he will find someone else.',
    ],
    finalLinesZh: [
      '把门打开。我要看看里面到底是谁。',
      '这单还没结束，下一单已经来了。',
      '如果我不接，他就会去找别人。',
    ],
    sounds: ['暴雨敲打铁皮雨棚的声音，远处车辆驶过积水。', '楼道里的电流嗡鸣，塑料袋被风摩擦。', '停尸间冷柜的低频运转声，滴水声。', '电梯提示音在空楼层里回响。'],
    music: ['sustained double bass with slow electronic pulse.', 'almost silent, a single muted drum hit at the turn.', 'cold synth pad with restrained rhythm.', 'N/A'],
    translationEpisodes: 3,
    zhLinesA: [
      '这一单的收件人，三天前就已经死了。',
      '备注还在更新，死人不会打字。',
      '你确定这个盒子是从 604 拿出来的？',
      '监控少了一段，正好是送达的那一分钟。',
    ],
    zhLinesB: [
      '所以要么有人在替他收件，要么他根本没死。',
      '我查过死亡登记，名字和身份证号都对得上。',
      '盒子的重量不对，里面不像食物。',
      '雨停之前，我们必须找到第二个买家。',
    ],
  },
  {
    name: '病历上的死亡',
    title: '病历上的死亡',
    premise: '急诊护士苏晴在病历系统里看到自己的死亡记录，死亡时间写着明天凌晨三点。',
    style: '悬疑推理',
    epSeconds: 24,
    shotSeconds: 6,
    scenes: 4,
    complete: 5,
    incomplete: [6],
    modelProfile: 'local-deepseek',
    models: { story: 'deepseek-r1:8b', image: 'deepseek-r1:8b', video: 'deepseek-r1:8b' },
    updatedAt: '2026-12-02T18:30:00+08:00',
    hero: 'SU',
    support: 'GU',
    third: 'PATIENT',
    heroCn: '苏晴',
    supportCn: '顾言',
    thirdCn: '七号床病人',
    heroAsset: 'IMG-CHAR-SU',
    propEn: 'CHART',
    propCn: '病历夹',
    characters: [
      {
        id: 'CHAR-SU',
        name: 'SU',
        aliases: ['苏护士', '晴姐'],
        role: '急诊护士',
        gender: 'female',
        age: '29',
        build: 'slim',
        hair: 'shoulder-length black hair',
        wardrobe: 'navy nurse scrubs and a white cardigan',
        voice: 'clear, controlled mezzo',
        assetId: 'IMG-CHAR-SU',
      },
      {
        id: 'CHAR-GU',
        name: 'GU',
        aliases: ['顾医生', '顾言'],
        role: '急诊医生',
        gender: 'male',
        age: '35',
        build: 'tall, lean',
        hair: 'short dark hair, slightly messy',
        wardrobe: 'white coat over blue scrubs',
        voice: 'low, measured baritone',
        assetId: 'IMG-CHAR-GU',
      },
      {
        id: 'CHAR-PATIENT',
        name: 'PATIENT',
        aliases: ['七号床', '无名病人'],
        role: '七号床病人',
        gender: 'male',
        age: '60',
        build: 'frail',
        hair: 'thin grey hair',
        wardrobe: 'hospital gown and a faded wristband',
        voice: 'whispered, breathless',
        assetId: 'IMG-CHAR-PATIENT',
      },
    ],
    assets: [
      { id: 'IMG-CHAR-SU', kind: 'CHAR', cn: '苏晴', facts: '29岁女性，清瘦，黑色齐肩发，深蓝护士服外搭白色开衫', en: 'SU' },
      { id: 'IMG-CHAR-GU', kind: 'CHAR', cn: '顾言', facts: '35岁男性，高瘦，短黑发，白大褂内搭蓝色洗手衣', en: 'GU' },
      { id: 'IMG-CHAR-PATIENT', kind: 'CHAR', cn: '七号床病人', facts: '60岁男性，虚弱，稀疏灰发，病号服和旧腕带', en: 'PATIENT' },
      { id: 'IMG-LOC-ER', kind: 'LOC', cn: '急诊大厅', facts: '冷白灯，蓝色隔帘，候诊椅，地面有消毒水反光', en: 'ER' },
      { id: 'IMG-PROP-CHART', kind: 'PROP', cn: '病历夹', facts: '蓝色塑料病历夹，边角磨损，标签写着 7 号床', en: 'CHART' },
    ],
    locations: [
      { name: 'ER', cn: '急诊大厅', assetId: 'IMG-LOC-ER' },
      { name: 'CORRIDOR', cn: '走廊', assetId: 'IMG-LOC-CORRIDOR' },
      { name: 'RECORDS ROOM', cn: '病历室', assetId: 'IMG-LOC-RECORDS' },
      { name: 'WARD 7', cn: '七号病房', assetId: 'IMG-LOC-WARD-7' },
    ],
    titles: ['明天的死亡记录', '七号床', '凌晨三点', '被删的医嘱', '顾言的签字'],
    clues: ['死亡记录', '七号床的腕带', '被删掉的医嘱', '凌晨三点的排班表', '顾言的签字'],
    complications: ['记录上的死亡时间正是明天凌晨三点', '七号床的病人声称自己已经死过一次', '系统里多出一份没有医生的抢救记录'],
    decisions: ['留在医院等凌晨三点', '调出病历室的后台日志', '去找顾言对质', '把死亡记录拍下来发给院外的人'],
    hooks: ['死亡记录是谁录的？', '七号床为什么知道苏晴的名字？', '顾言为什么删掉医嘱？', '凌晨三点会发生什么？'],
    actions: [
      '{hero}在分诊台前停下，屏幕上的名字让她指尖发冷。',
      '{support}从抢救室出来，手套上还沾着未干的血。',
      '{hero}推开病历室的门，冷气从一排铁柜里涌出来。',
      '{third}坐在七号床边，手腕上的旧腕带已经磨白。',
      '{hero}把病历夹翻到最后一页，那里多出一行陌生的签名。',
    ],
    reactions: [
      '{support}皱眉，伸手挡住屏幕，像是怕被别人看见。',
      '{third}抬起头，眼神越过{hero}，落在走廊尽头。',
      '{hero}听见自己的心跳，和监护仪的提示音叠在一起。',
      '{support}把签字笔放回口袋，动作比平时慢了半拍。',
    ],
    beats: [
      '系统弹出一行红字：该患者已于明日 03:00 死亡。',
      '走廊尽头的挂钟停在两点五十九分，秒针却还在走。',
      '七号床的监护仪突然拉成一条直线，病人却坐了起来。',
      '病历室的灯闪了一下，铁柜深处传来纸张翻动的声音。',
    ],
    linesA: [
      'The timestamp on this record is three a.m. tomorrow.',
      'Bed Seven signed a death notice last night.',
      'Who changed the order? That is not my signature.',
      'Gu, where were you at three a.m. yesterday?',
      'If this record is real, I have less than twenty-four hours.',
    ],
    linesB: [
      'Keep your voice down. Back up the record first.',
      'I checked the roster. No one should be in Records at three.',
      'Bed Seven has no family and no transfer record.',
      'The signature is mine, but I never signed that page.',
      'Someone is using the hospital system to write our ending in advance.',
    ],
    finalLines: [
      'Before three a.m., I want to know who wrote it.',
      'Turn off the light. I want to see who he really is.',
      'If this record is going to come true, I will change it.',
    ],
    finalLinesZh: [
      '凌晨三点之前，我要知道是谁写的。',
      '把七号床的灯关掉，我要看他到底是谁。',
      '如果这份记录会成真，那我就改掉它。',
    ],
    sounds: ['急诊大厅的监护仪提示音，轮床滚过地面的声音。', '病历室空调的低鸣，铁柜门被拉开的摩擦声。', '走廊里遥远的广播声，脚步声。', '七号病房里单调的滴答声。'],
    music: ['sparse piano single notes with long gaps.', 'low string swell that gradually tightens.', 'N/A', 'subtle heartbeat pulse that stops abruptly at the end.'],
    translationEpisodes: 0,
    zhLinesA: [
      '这份记录的时间，是明天凌晨三点。',
      '七号床的病人，昨晚就签过死亡通知。',
      '谁动了医嘱？系统里没有我的签字。',
      '如果记录是真的，我现在只剩下不到二十四小时。',
    ],
    zhLinesB: [
      '别声张，先把记录备份下来。',
      '我查过排班表，凌晨三点不该有人在病历室。',
      '签名是我的，但我从来没有签过这一页。',
      '有人在用医院的系统，提前写好了我们的结局。',
    ],
  },
  {
    name: '后视镜的乘客',
    title: '后视镜的乘客',
    premise: '夜班出租车司机赵启在后视镜里看见一位乘客，但后座空无一人。',
    style: '惊悚悬疑',
    epSeconds: 18,
    shotSeconds: 6,
    scenes: 3,
    complete: 0,
    incomplete: [],
    modelProfile: '',
    models: { story: 'qwen3.5:4b', image: 'qwen3.5:4b', video: 'qwen3.5:4b' },
    updatedAt: '2026-11-28T09:15:00+08:00',
    hero: 'ZHAO',
    support: 'PASSENGER',
    third: 'DISPATCH',
    heroCn: '赵启',
    supportCn: '乘客',
    thirdCn: '调度员',
    heroAsset: 'IMG-CHAR-ZHAO',
    propEn: 'METER',
    propCn: '计价器',
    characters: [
      {
        id: 'CHAR-ZHAO',
        name: 'ZHAO',
        aliases: ['赵师傅', '夜班司机'],
        role: '主角',
        gender: 'male',
        age: '41',
        build: 'medium, tired shoulders',
        hair: 'short greying hair',
        wardrobe: 'dark taxi jacket with a worn collar',
        voice: 'low, weary baritone',
        assetId: 'IMG-CHAR-ZHAO',
      },
      {
        id: 'CHAR-PASSENGER',
        name: 'PASSENGER',
        aliases: ['后座乘客', '雨衣人'],
        role: '神秘乘客',
        gender: 'unknown',
        age: 'unknown',
        build: 'indistinct',
        hair: 'hidden under a hood',
        wardrobe: 'black raincoat, no visible face',
        voice: 'whispered, close to the ear',
        assetId: 'IMG-CHAR-PASSENGER',
      },
      {
        id: 'CHAR-DISPATCH',
        name: 'DISPATCH',
        aliases: ['调度', '电台'],
        role: '出租车调度员',
        gender: 'female',
        age: 'unknown',
        build: 'voice only',
        hair: 'not visible',
        wardrobe: 'not visible',
        voice: 'flat radio-filtered alto',
        assetId: 'IMG-CHAR-DISPATCH',
      },
    ],
    assets: [
      { id: 'IMG-CHAR-ZHAO', kind: 'CHAR', cn: '赵启', facts: '41岁男性，中等身材，灰黑短发，深色出租车夹克', en: 'ZHAO' },
      { id: 'IMG-CHAR-PASSENGER', kind: 'CHAR', cn: '乘客', facts: '黑色雨衣，兜帽遮脸，轮廓不清晰，无法判断性别', en: 'PASSENGER' },
      { id: 'IMG-LOC-TAXI', kind: 'LOC', cn: '夜班出租车', facts: '旧款出租车，米色座套，后视镜有裂痕，雨夜霓虹反光', en: 'TAXI' },
      { id: 'IMG-PROP-METER', kind: 'PROP', cn: '计价器', facts: '老式计价器，红色数字，外壳有磨损', en: 'METER' },
    ],
    locations: [
      { name: 'TAXI', cn: '夜班出租车', assetId: 'IMG-LOC-TAXI' },
      { name: 'EMPTY ROAD', cn: '空路', assetId: 'IMG-LOC-EMPTY-ROAD' },
      { name: 'TUNNEL', cn: '隧道', assetId: 'IMG-LOC-TUNNEL' },
    ],
    titles: [],
    clues: ['后视镜里的影子', '后座的水渍', '计价器自己跳字', '电台里的空白频道'],
    complications: ['后座明明没有人，计价器却在继续跳', '电台里传来赵启自己的声音', '隧道尽头的出口消失了'],
    decisions: ['把车停在路边', '回头看清后座', '关掉电台继续开', '把乘客送到目的地'],
    hooks: ['后视镜里的人是谁？', '目的地为什么是赵启自己的家？', '电台为什么在播明天的新闻？'],
    actions: [
      '{hero}把车停在空路边，雨刷在挡风玻璃上来回划。',
      '{hero}抬眼看后视镜，镜子里多出一双没有反光的眼睛。',
      '{third}的声音从电台里传出，夹杂着电流噪声。',
    ],
    reactions: [
      '后座传来一声很轻的呼吸，像有人贴着{hero}的耳朵。',
      '计价器的红色数字跳过一格，又跳回来。',
      '电台的频道自己切换，播出一段没有日期的新闻。',
    ],
    beats: [
      '后视镜里的乘客抬起手，指向一条不存在的街。',
      '雨突然停了，车窗外的路灯一盏接一盏熄灭。',
      '计价器停在一个从未见过的数字上。',
    ],
    linesA: [
      'Is there someone in the back?',
      'Where did you get in?',
      'This address... it is my home.',
    ],
    linesB: [
      'Driver, keep going.',
      'Do not look back.',
      'You will know when we get there.',
    ],
    finalLines: [
      'I am not going to that address.',
      'Who are you?',
      'I am canceling this ride.',
    ],
    finalLinesZh: [
      '我不去这个地址。',
      '你到底是谁？',
      '这单我不接了。',
    ],
    sounds: ['雨刷摩擦玻璃，发动机低鸣。', '电台电流声，远处雷声。', '隧道里的回声，计价器跳字声。'],
    music: ['N/A', 'very low sustained drone.', 'single-note piano that cuts off abruptly.'],
    translationEpisodes: 0,
    zhLinesA: ['后座有人吗？', '你从哪里上车的？', '这个地址，是我家。'],
    zhLinesB: ['师傅，继续开。', '别回头。', '你到了就知道了。'],
  },
  {
    name: '顶层求救声',
    title: '顶层求救声',
    premise: '刚搬进顶层公寓的程野，每晚都能听见楼上传来的求救声，但物业说顶层上面没有住户。',
    style: '都市现实',
    epSeconds: 36,
    shotSeconds: 6,
    scenes: 6,
    complete: 28,
    incomplete: [],
    modelProfile: '',
    models: { story: 'qwen3.5:4b', image: 'qwen3.5:4b', video: 'qwen3.5:4b' },
    updatedAt: '2026-12-01T22:40:00+08:00',
    hero: 'CHENG',
    support: 'LI',
    third: 'VOICE',
    heroCn: '程野',
    supportCn: '李阿姨',
    thirdCn: '楼上的声音',
    heroAsset: 'IMG-CHAR-CHENG',
    propEn: 'CEILING',
    propCn: '天花板',
    characters: [
      {
        id: 'CHAR-CHENG',
        name: 'CHENG',
        aliases: ['程工', '顶楼住户'],
        role: '主角',
        gender: 'male',
        age: '30',
        build: 'tall, lean',
        hair: 'short black hair',
        wardrobe: 'grey home shirt and black trousers',
        voice: 'quiet, rational tenor',
        assetId: 'IMG-CHAR-CHENG',
      },
      {
        id: 'CHAR-LI',
        name: 'LI',
        aliases: ['李阿姨', '物业'],
        role: '物业管理员',
        gender: 'female',
        age: '55',
        build: 'short, round',
        hair: 'curled short hair',
        wardrobe: 'dark blue property-management uniform',
        voice: 'warm but evasive mezzo',
        assetId: 'IMG-CHAR-LI',
      },
      {
        id: 'CHAR-VOICE',
        name: 'VOICE',
        aliases: ['楼上的声音', '求救声'],
        role: '未知',
        gender: 'unknown',
        age: 'unknown',
        build: 'not visible',
        hair: 'not visible',
        wardrobe: 'not visible',
        voice: 'muffled, childlike whisper',
        assetId: 'IMG-CHAR-VOICE',
      },
    ],
    assets: [
      { id: 'IMG-CHAR-CHENG', kind: 'CHAR', cn: '程野', facts: '30岁男性，高瘦，短黑发，灰色家居衬衫', en: 'CHENG' },
      { id: 'IMG-CHAR-LI', kind: 'CHAR', cn: '李阿姨', facts: '55岁女性，矮胖，短卷发，深蓝物业制服', en: 'LI' },
      { id: 'IMG-CHAR-VOICE', kind: 'CHAR', cn: '楼上的声音', facts: '不可见角色，只有模糊的声音从天花板或门后传来', en: 'VOICE' },
      { id: 'IMG-LOC-TOP-FLOOR', kind: 'LOC', cn: '顶层走廊', facts: '狭窄走廊，白色墙面，尽头有一扇没有门牌的铁门', en: 'TOP FLOOR' },
      { id: 'IMG-LOC-APARTMENT', kind: 'LOC', cn: '顶层公寓', facts: '简单现代公寓，落地窗，天花板有一块新补的水渍', en: 'APARTMENT' },
    ],
    locations: [
      { name: 'TOP FLOOR', cn: '顶层走廊', assetId: 'IMG-LOC-TOP-FLOOR' },
      { name: 'APARTMENT', cn: '顶层公寓', assetId: 'IMG-LOC-APARTMENT' },
      { name: 'ELEVATOR', cn: '电梯', assetId: 'IMG-LOC-ELEVATOR' },
      { name: 'PROPERTY OFFICE', cn: '物业办公室', assetId: 'IMG-LOC-PROPERTY-OFFICE' },
      { name: 'ROOF', cn: '天台', assetId: 'IMG-LOC-ROOF' },
    ],
    titles: (() => {
      const motifs = ['楼上的脚步', '不存在的住户', '停电的电梯', '凌晨的求救', '物业的钥匙', '天花板的水渍', '最后一通电话'];
      return Array.from({ length: 28 }, (_, index) => '第' + (index + 1) + '夜：' + motifs[index % motifs.length]);
    })(),
    clues: ['楼上的脚步声', '天花板的水渍', '物业的旧钥匙', '电梯停在不存在的 33 层', '凌晨的求救录音'],
    complications: ['物业说顶层上面没有住户', '李阿姨拒绝交出 33 层的钥匙', '录音里的声音叫出了程野的名字'],
    decisions: ['凌晨守在客厅等声音', '偷偷配一把电梯钥匙', '去物业办公室翻旧档案', '从消防通道走上天台'],
    hooks: ['楼上到底有没有人？', '33 层为什么在电梯里？', '李阿姨在隐瞒什么？', '求救声为什么叫程野的名字？'],
    actions: [
      '{hero}在客厅停下，头顶传来三下很轻的敲击。',
      '{hero}把手机贴在耳边，录音里有人在喊他的名字。',
      '{support}站在门口，手里攥着一串没有标签的钥匙。',
      '{hero}按下电梯的 33 层按钮，楼层显示却开始倒退。',
      '{hero}掀开天花板检修口，灰尘和冷风一起落下来。',
    ],
    reactions: [
      '{support}的目光躲开{hero}，说这栋楼没有 33 层。',
      '头顶的声音停了，随后变成一阵拖拽重物的摩擦声。',
      '{hero}看见水渍正在缓慢扩散，形状像一只张开的手。',
      '{support}把钥匙藏到身后，手指却在发抖。',
    ],
    beats: [
      '凌晨一点，楼上的脚步从卧室走到客厅，又停在{hero}头顶。',
      '电梯门打开，外面是一条不属于这栋楼的走廊。',
      '物业档案里多出一张 33 层的住户登记表，姓名栏写着{hero}。',
      '求救声突然变成笑声，然后彻底消失。',
    ],
    linesA: [
      'There is someone upstairs. I can hear them.',
      'Does this building even have a 33rd floor?',
      'Li, give me the key.',
      'The voice in the recording... why is it calling my name?',
      'If no one is up there, who is walking?',
    ],
    linesB: [
      'You just moved in. Old buildings make noises at night.',
      'The 33rd floor is a utility floor. No one can go up there.',
      'Do not go up. There is nothing up there.',
      'I have worked here twenty years. No one has ever lived above the top floor.',
      'Mr. Cheng, some doors are better left closed.',
    ],
    finalLines: [
      'I am going up there tonight.',
      'If there is no one up there, I will tear the door down.',
      'This time, I am not waiting for sunrise.',
    ],
    finalLinesZh: [
      '我今天一定要上去看看。',
      '如果上面没人，我就把门拆了。',
      '这次，我不会再等天亮。',
    ],
    sounds: ['老楼管道的低鸣，远处电梯运行声。', '天花板上的拖拽声，灰尘落下。', '电梯提示音在空走廊里回响。', '物业办公室的挂钟滴答声。'],
    music: ['low ambient drone with sparse piano notes.', 'N/A', 'slow strings that gradually rise.', 'near-silent, only a heartbeat-like pulse.'],
    translationEpisodes: 0,
    zhLinesA: [
      '楼上有人，我听得见。',
      '这栋楼到底有没有 33 层？',
      '李阿姨，把钥匙给我。',
      '如果上面没人，那是谁在走路？',
    ],
    zhLinesB: [
      '你刚搬来，可能还不习惯。老楼晚上会有声音。',
      '33 层是设备层，进不去。',
      '别上去，上面什么都没有。',
      '程先生，有些门还是别打开。',
    ],
  },
];

function characterByAsset(series, assetId) {
  return series.characters.find((item) => item.assetId === assetId) || series.characters[0];
}

function locationAt(series, sceneIndex) {
  return series.locations[(sceneIndex - 1) % series.locations.length];
}

function episodeTitle(series, number) {
  if (series.name === '病历上的死亡' && number === 6) return '未完成的第六集';
  return series.titles[number - 1] || '第 ' + number + ' 集';
}

function episodeContext(series, number, sceneIndex) {
  const location = locationAt(series, sceneIndex);
  return {
    hero: series.hero,
    support: series.support,
    third: series.third,
    heroCn: series.heroCn,
    supportCn: series.supportCn,
    thirdCn: series.thirdCn,
    clue: series.clues[(number + sceneIndex) % series.clues.length],
    complication: series.complications[(number + sceneIndex) % series.complications.length],
    decision: series.decisions[(number + sceneIndex) % series.decisions.length],
    hook: series.hooks[(number - 1) % series.hooks.length],
    location: location.name,
    locationCn: location.cn,
    assetId: location.assetId,
    prop: series.propEn,
    propCn: series.propCn,
    episode: epId(number),
    scene: sceneIndex,
  };
}

function allAssets(series) {
  const assets = series.assets.slice();
  for (const location of series.locations) {
    if (assets.some((asset) => asset.id === location.assetId)) continue;
    assets.push({
      id: location.assetId,
      kind: 'LOC',
      cn: location.cn,
      facts: location.cn + '的固定空间锚点，保持入口、窗户和主要家具的相对位置不变',
      en: location.name,
    });
  }
  return assets;
}

function englishAction(series, context) {
  const templates = [
    'Rain streaks the {location} as {hero} studies {clue} without blinking.',
    '{hero} stops at the threshold, breath held, eyes fixed on {clue}.',
    '{support} moves through the {location}, careful not to disturb the scene.',
    '{hero} turns the {prop} over in his hands, reading the marks on its seal.',
    'A phone buzzes in the dark; the screen lights up with a new message.',
    '{hero} checks the corridor behind him, then steps deeper into the {location}.',
  ];
  return fill(templates[(context.scene + Number(context.episode.slice(2))) % templates.length], context);
}

function englishReaction(series, context) {
  const templates = [
    '{support} glances toward the corridor, jaw tight.',
    '{hero} exhales slowly, but does not move away from {clue}.',
    'The sound repeats, closer this time, and the air goes still.',
    '{support} lowers their voice, as if the walls could hear.',
    'Neither of them speaks; the silence stretches until it feels physical.',
  ];
  return fill(templates[(context.scene + Number(context.episode.slice(2))) % templates.length], context);
}

function englishLineA(series, context) {
  return fill(series.linesA[(context.scene + Number(context.episode.slice(2))) % series.linesA.length], context);
}

function englishLineB(series, context) {
  return fill(series.linesB[(context.scene + Number(context.episode.slice(2))) % series.linesB.length], context);
}

function englishBeat(series, context) {
  const templates = [
    'Outside, the rain stops for a single breath, then returns harder.',
    'The phone screen flickers and shows a new line: DO NOT OPEN.',
    'A light dies at the end of the corridor, leaving only green exit glow.',
    'Something scrapes inside the {prop}; everyone freezes.',
    'A distant elevator chimes, although this floor has no elevator.',
  ];
  return fill(templates[(context.scene + Number(context.episode.slice(2))) % templates.length], context);
}

function sceneDialogue(series, number, context) {
  if (context.scene === series.scenes) {
    return fill(series.finalLines[number % series.finalLines.length], context);
  }
  return englishLineA(series, context);
}

function buildScript(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# ' + id + ' · ' + title, ''];
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    lines.push('## ' + id + '-' + sceneId(scene) + ' INT · ' + context.location + ' · ' + (scene % 2 === 0 ? 'NIGHT' : 'NIGHT'));
    lines.push('[' + englishAction(series, context) + ']');
    lines.push(series.hero + ': ' + sceneDialogue(series, number, context));
    lines.push('[' + englishReaction(series, context) + ']');
    lines.push('[' + englishBeat(series, context) + ']');
    lines.push('');
  }
  return lines.join('\n');
}

function buildZhScript(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# ' + id + ' · ' + title, ''];
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    lines.push('## ' + id + '-' + sceneId(scene) + ' INT · ' + context.location + ' · NIGHT');
    lines.push('[' + context.locationCn + '里，' + series.heroCn + '盯着' + context.clue + '，呼吸放得很轻。]');
    const line = scene === series.scenes
      ? fill((series.finalLinesZh || series.finalLines)[number % (series.finalLinesZh || series.finalLines).length], context)
      : fill(series.zhLinesA[(scene + number) % series.zhLinesA.length], context);
    lines.push(series.hero + ': ' + line);
    lines.push('[' + context.complication + '，空气像被冻住了一瞬。]');
    lines.push('');
  }
  return lines.join('\n');
}

function assetPrompt(series, asset) {
  if (asset.kind === 'CHAR') {
    const character = series.characters.find((item) => item.assetId === asset.id) || {};
    return (
      'Character reference board for ' + (character.name || asset.en || asset.cn) +
      ': a ' + (character.age || 'adult') + '-year-old ' + (character.gender || 'person') +
      ', ' + (character.build || 'neutral build') + ', ' + (character.hair || 'neutral hair') +
      ', wearing ' + (character.wardrobe || 'a simple neutral outfit') +
      '. Left half-body portrait and right full-body front / three-quarter / side / back views on a neutral studio background; ' +
      'identity anchors locked; no text, no watermark, no logo.'
    );
  }
  if (asset.kind === 'LOC') {
    return (
      'Empty location plate for ' + asset.cn + ': ' + asset.facts +
      '. Wide establishing view with fixed architectural anchors and clear relative positions; no people; ' +
      'cinematic 35mm, practical light, no text, no watermark, no logo.'
    );
  }
  return (
    'Prop reference for ' + asset.cn + ': ' + asset.facts +
    '. Three-quarter view and top view, consistent scale and material, neutral seamless background; ' +
    'no text, no watermark, no logo.'
  );
}

function buildImagePrompt(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# 图片提示词 · ' + id + ' · ' + title, '', '## 资产'];
  for (const asset of allAssets(series)) {
    lines.push('### ' + asset.id);
    lines.push('- 类型：' + asset.kind);
    lines.push('- 参考：固定' + (asset.kind === 'CHAR' ? '角色板' : asset.kind === 'LOC' ? '地点母版' : '道具母版') + '；不得跨图改变身份、材质或尺度。');
    lines.push('English prompt: ' + assetPrompt(series, asset));
    lines.push('');
  }
  lines.push('## 关键帧');
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    lines.push('### SHOT-' + id + '-' + pad(scene, 2));
    lines.push('- 参考：' + series.heroAsset + '、' + context.assetId);
    lines.push(
      'English prompt: Medium shot in ' + context.location + ', ' + series.hero +
      ' holds ' + series.propEn + ' and stares toward ' + context.clue +
      '; rain-slick surfaces, cold practical light, one frozen performance beat, ' +
      'cinematic 35mm, shallow depth of field, no text, no watermark, no logo.'
    );
    lines.push('');
  }
  return lines.join('\n');
}

function buildAssetsPrompt(series, number) {
  const id = epId(number);
  const labels = { CHAR: '角色', LOC: '地点', PROP: '道具' };
  const lines = [
    '# ' + id + ' 角色 / 资产',
    '',
    '> 本文件是角色、地点和道具的锁定参考。图片提示词会直接复用这里的设定。',
    '',
  ];
  for (const kind of ['CHAR', 'LOC', 'PROP']) {
    const group = allAssets(series).filter((asset) => asset.kind === kind);
    if (!group.length) continue;
    lines.push('## ' + labels[kind]);
    lines.push('');
    for (const asset of group) {
      lines.push('### ' + asset.id + ' · ' + asset.en);
      lines.push('- 类型：' + labels[kind]);
      lines.push('- 中文名：' + asset.cn);
      lines.push('- 锁定设定：' + asset.facts);
      lines.push('');
      lines.push(assetPrompt(series, asset));
      lines.push('');
    }
  }
  return lines.join('\n');
}

function buildVideoPrompt(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# 视频提示词 · ' + id + ' · ' + title, ''];
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    const dialogue = sceneDialogue(series, number, context);
    const sound = series.sounds[(scene + number) % series.sounds.length];
    const music = series.music[(scene + number) % series.music.length];
    lines.push('## MOTION-' + id + '-' + pad(scene, 2));
    lines.push('- 模式：I2VA');
    lines.push('- 首帧：SHOT-' + id + '-' + pad(scene, 2));
    lines.push('- 时长：' + series.shotSeconds + 's');
    lines.push('- 输入参考图：SHOT-' + id + '-' + pad(scene, 2));
    lines.push('');
    lines.push(
      'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.'
    );
    lines.push('');
    lines.push(
      'integrated_multimodal_description: [Shot 1] Medium shot in ' + context.location + '. ' +
      series.hero + ' stands still beside ' + context.clue +
      ', rain or cold light defining the space. One simple action: ' +
      series.hero + ' lifts the ' + series.propEn +
      ' and turns toward the sound. The camera holds a slow push-in and stops on a static end state; ' +
      'no on-screen text, no subtitles, no captions.'
    );
    lines.push('(S1) ' + series.hero + ' says: <d>[English] ' + dialogue + '</d>');
    lines.push('');
    lines.push('overall_soundscape: ' + sound);
    lines.push('non_diegetic_music: ' + music);
    lines.push('');
  }
  return lines.join('\n');
}

function buildZhImagePrompt(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# 图片提示词 · ' + id + ' · ' + title, '', '## 资产'];
  for (const asset of allAssets(series)) {
    lines.push('### ' + asset.id);
    lines.push('- 类型：' + asset.kind);
    lines.push('- 参考：固定' + (asset.kind === 'CHAR' ? '角色板' : asset.kind === 'LOC' ? '地点母版' : '道具母版') + '；不得跨图改变身份、材质或尺度。');
    lines.push('中文提示：' + asset.cn + '，' + asset.facts + '。中性背景，保持外观锚点稳定，不要文字、水印或 logo。');
    lines.push('');
  }
  lines.push('## 关键帧');
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    lines.push('### SHOT-' + id + '-' + pad(scene, 2));
    lines.push('- 参考：' + series.heroAsset + '、' + context.assetId);
    lines.push('中文提示：中景，' + context.locationCn + '，' + series.heroCn + '拿着' + series.propCn + '，视线落在' + context.clue + '上；冷色实用光，雨夜反光，冻结一个表演瞬间。');
    lines.push('');
  }
  return lines.join('\n');
}

function buildZhVideoPrompt(series, number) {
  const id = epId(number);
  const title = episodeTitle(series, number);
  const lines = ['# 视频提示词 · ' + id + ' · ' + title, ''];
  for (let scene = 1; scene <= series.scenes; scene += 1) {
    const context = episodeContext(series, number, scene);
    const dialogue = sceneDialogue(series, number, context);
    lines.push('## MOTION-' + id + '-' + pad(scene, 2));
    lines.push('- 模式：I2VA');
    lines.push('- 首帧：SHOT-' + id + '-' + pad(scene, 2));
    lines.push('- 时长：' + series.shotSeconds + 's');
    lines.push('- 输入参考图：SHOT-' + id + '-' + pad(scene, 2));
    lines.push('');
    lines.push('在目标视频 0.00 秒处，完整引用 <Picture 1>（来自 [Shot 1]）。');
    lines.push('');
    lines.push(
      'integrated_multimodal_description: [Shot 1] 中景，' + context.locationCn + '。' +
      series.heroCn + '停在' + context.clue + '旁，冷光勾勒出空间。' +
      '一个简单动作：' + series.heroCn + '抬起' + series.propCn + '，转向声音来源。' +
      '镜头缓慢推近，结束在一个静止状态；画面不出现字幕、说明文字或台词叠加。'
    );
    lines.push('(S1) ' + series.hero + ' says: <d>[English] ' + dialogue + '</d>');
    lines.push('');
    lines.push('overall_soundscape: ' + series.sounds[(scene + number) % series.sounds.length]);
    lines.push('non_diegetic_music: ' + series.music[(scene + number) % series.music.length]);
    lines.push('');
  }
  return lines.join('\n');
}

function buildValidation(series, number) {
  return [
    '# 校验报告 · ' + epId(number),
    '',
    '- 致命错误：0',
    '- 警告：0',
    '- 结论：通过，可以发布',
    '',
    '## 检查项',
    '- 场次与时长：通过（' + series.scenes + ' 场 × ' + series.shotSeconds + ' 秒 = ' + (series.scenes * series.shotSeconds) + ' 秒）',
    '- 角色一致性：通过',
    '- H3 三字段：通过',
    '- 对白预算：通过',
    '- 参考图绑定：通过',
    '',
    '## 备注',
    '这是本地测试数据，用于验证多系列切换、懒加载、批量队列和导出；未调用模型。',
    '',
  ].join('\n');
}

function buildManifest(series, number, generatedAt) {
  return {
    id: epId(number),
    title: episodeTitle(series, number),
    duration: series.epSeconds,
    scenes: series.scenes,
    shotSeconds: series.shotSeconds,
    generatedAt,
    modelProfile: series.modelProfile || '',
    models: series.models,
    style: series.style,
    validation: 'passed',
    checksum: checksum(series.name + '|' + epId(number) + '|' + generatedAt),
  };
}

function buildEpisodeTexts(series, number, generatedAt) {
  return {
    script: buildScript(series, number),
    assets: buildAssetsPrompt(series, number),
    image: buildImagePrompt(series, number),
    video: buildVideoPrompt(series, number),
    validation: buildValidation(series, number),
    manifest: buildManifest(series, number, generatedAt),
    zhScript: buildZhScript(series, number),
    zhImage: buildZhImagePrompt(series, number),
    zhVideo: buildZhVideoPrompt(series, number),
  };
}

function buildStageMeta(series, number, generatedAt, stages) {
  return {
    version: 1,
    title: episodeTitle(series, number),
    stateBefore: 'Series start.',
    stages: {
      script: { status: stages.script ? 'done' : 'pending', at: stages.script ? generatedAt : '' },
      assets: { status: stages.assets ? 'done' : 'pending', at: stages.assets ? generatedAt : '' },
      image: { status: stages.image ? 'done' : 'pending', at: stages.image ? generatedAt : '' },
      video: { status: stages.video ? 'done' : 'pending', at: stages.video ? generatedAt : '' },
    },
    updatedAt: generatedAt,
  };
}

function buildEpisodeSummary(series, number) {
  const context = episodeContext(series, number, series.scenes);
  return {
    id: epId(number),
    title: episodeTitle(series, number),
    summary: series.heroCn + '在' + context.locationCn + '追查' + context.clue + '，却发现' + context.complication + '。',
    stateAfter: series.heroCn + '带着' + series.propCn + '离开' + context.locationCn + '，决定' + context.decision + '。',
    hook: context.hook,
  };
}

function buildArchive(series) {
  const lastNumber = series.complete;
  const lastId = lastNumber > 0 ? epId(lastNumber) : '';
  const episodes = Array.from({ length: lastNumber }, (_, index) => buildEpisodeSummary(series, index + 1));
  return {
    version: 1,
    title: series.title,
    premise: series.premise,
    style: series.style,
    epSeconds: series.epSeconds,
    shotSeconds: series.shotSeconds,
    initialState: 'Series start.',
    state: episodes.length ? episodes[episodes.length - 1].stateAfter : 'Series start.',
    hooks: episodes.length ? [episodes[episodes.length - 1].hook] : [],
    characters: series.characters.map((character) => ({
      ...character,
      firstEp: lastNumber > 0 ? 'EP001' : '',
      lastEp: lastId,
    })),
    assets: allAssets(series).map((asset) => ({
      ...asset,
      firstEp: lastNumber > 0 ? 'EP001' : '',
      lastEp: lastId,
    })),
    episodes,
    updatedAt: series.updatedAt,
    modelProfile: series.modelProfile || '',
  };
}

function archiveMarkdown(archive) {
  const lines = [];
  lines.push('# 系列档案：' + archive.title);
  lines.push('');
  lines.push('- 梗概：' + archive.premise);
  lines.push('- 风格：' + archive.style);
  lines.push('- 每集时长：' + archive.epSeconds + ' 秒');
  lines.push('- 单镜时长：' + archive.shotSeconds + ' 秒');
  lines.push('- 当前状态：' + archive.state);
  lines.push('- 未回收钩子：' + ((archive.hooks || []).join('；') || '无'));
  lines.push('');
  lines.push('## 角色');
  if (!archive.characters.length) {
    lines.push('- 暂无');
  } else {
    for (const character of archive.characters) {
      lines.push('- **' + character.name + '**（' + character.id + '）');
      const bits = [];
      if (character.gender) bits.push('性别：' + character.gender);
      if (character.age) bits.push('年龄：' + character.age);
      if (character.build) bits.push('体型：' + character.build);
      if (character.hair) bits.push('发型：' + character.hair);
      if (character.wardrobe) bits.push('默认造型：' + character.wardrobe);
      if (character.voice) bits.push('音色：' + character.voice);
      if (character.assetId) bits.push('形象锚点：`' + character.assetId + '`');
      if (character.aliases && character.aliases.length) bits.push('别名：' + character.aliases.join('、'));
      if (bits.length) lines.push('  - ' + bits.join('；'));
    }
  }
  lines.push('');
  lines.push('## 资产');
  if (!archive.assets.length) {
    lines.push('- 暂无');
  } else {
    for (const asset of archive.assets) {
      lines.push('- `' + asset.id + '`（' + asset.kind + '，' + asset.cn + '）：' + asset.facts);
    }
  }
  lines.push('');
  lines.push('## 剧集');
  if (!archive.episodes.length) {
    lines.push('- 暂无');
  } else {
    for (const episode of archive.episodes) {
      lines.push('- ' + episode.id + ' ' + episode.title + '：' + episode.summary);
      lines.push('  - 结尾状态：' + episode.stateAfter);
      lines.push('  - 钩子：' + episode.hook);
    }
  }
  return lines.join('\n') + '\n';
}

function episodeGeneratedAt(series, number) {
  const total = Math.max(series.complete, number);
  const offset = (total - number) * 90;
  return isoAt(series.updatedAt, -offset);
}

function writeSeries(series) {
  const dir = path.join(SERIES_ROOT, series.name);
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, MARKER))) {
      throw new Error('拒绝覆盖非测试系列：' + series.name + '（缺少 ' + MARKER + '）');
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });

  const archive = buildArchive(series);
  writeJson(path.join(dir, '系列档案.json'), archive);
  writeFile(path.join(dir, '系列档案.md'), archiveMarkdown(archive));
  writeJson(path.join(dir, MARKER), {
    generator: 'tools/seed-test-data.js',
    generatedAt: new Date().toISOString(),
    series: series.name,
  });

  for (let number = 1; number <= series.complete; number += 1) {
    const epDir = path.join(dir, epId(number));
    fs.mkdirSync(epDir, { recursive: true });
    const generatedAt = episodeGeneratedAt(series, number);
    const texts = buildEpisodeTexts(series, number, generatedAt);
    writeFile(path.join(epDir, '剧本.md'), texts.script);
    writeFile(path.join(epDir, '角色资产.md'), texts.assets);
    writeFile(path.join(epDir, '图片提示词.md'), texts.image);
    writeFile(path.join(epDir, '视频提示词.md'), texts.video);
    writeFile(path.join(epDir, '校验报告.md'), texts.validation);
    writeJson(path.join(epDir, 'manifest.json'), texts.manifest);
    writeJson(
      path.join(epDir, '.stage.json'),
      buildStageMeta(series, number, generatedAt, {
        script: true,
        assets: true,
        image: true,
        video: true,
      })
    );
    writeFile(path.join(epDir, '.done'), generatedAt + '\n');
    if (number <= series.translationEpisodes) {
      writeFile(path.join(epDir, '剧本.zh.md'), texts.zhScript);
      writeFile(path.join(epDir, '图片提示词.zh.md'), texts.zhImage);
      writeFile(path.join(epDir, '视频提示词.zh.md'), texts.zhVideo);
    }
    const when = new Date(generatedAt);
    fs.utimesSync(epDir, when, when);
  }

  for (const number of series.incomplete) {
    const epDir = path.join(dir, epId(number));
    fs.mkdirSync(epDir, { recursive: true });
    const context = episodeContext(series, number, 1);
    const partial = [
      '# ' + epId(number) + ' · ' + episodeTitle(series, number),
      '',
      '## ' + epId(number) + '-SC001 INT · ' + context.location + ' · NIGHT',
      '[This episode stopped before image and video prompts were generated. It is intentionally incomplete test data.]',
      series.hero + ': ' + englishLineA(series, context),
      '',
    ].join('\n');
    writeFile(path.join(epDir, '剧本.md'), partial);
    writeJson(
      path.join(epDir, '.stage.json'),
      buildStageMeta(series, number, isoAt(series.updatedAt, -60), {
        script: true,
        assets: false,
        image: false,
        video: false,
      })
    );
    const when = new Date(isoAt(series.updatedAt, -60));
    fs.utimesSync(epDir, when, when);
  }

  const when = new Date(series.updatedAt);
  fs.utimesSync(dir, when, when);
}

function countFiles(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = countFiles(full);
      files += nested.files;
      bytes += nested.bytes;
    } else {
      files += 1;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

function main() {
  fs.mkdirSync(SERIES_ROOT, { recursive: true });
  for (const series of SERIES) {
    writeSeries(series);
  }
  console.log('测试数据已生成：' + path.join(SERIES_ROOT));
  let totalFiles = 0;
  let totalBytes = 0;
  for (const series of SERIES) {
    const dir = path.join(SERIES_ROOT, series.name);
    const stat = countFiles(dir);
    totalFiles += stat.files;
    totalBytes += stat.bytes;
    console.log(
      '- ' + series.name + '：完整 ' + series.complete + ' 集' +
      (series.incomplete.length ? ' / 未完成 ' + series.incomplete.map(epId).join('、') : '') +
      ' / ' + stat.files + ' 个文件 / ' + (stat.bytes / 1024).toFixed(1) + ' KB'
    );
  }
  console.log('合计：' + totalFiles + ' 个文件 / ' + (totalBytes / 1024).toFixed(1) + ' KB');
  console.log('未调用任何模型。');
}

main();
