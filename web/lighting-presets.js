const softbox = 'Octabox (Soft)';
const stripbox = 'Stripbox';
const spotlight = 'Fresnel Spotlight';

function light(azimuth, elevation, intensity, kelvin, {color, modifier = softbox, distance = 1.1} = {}) {
  return {
    enabled: intensity > 0,
    azimuth, elevation, intensity, kelvin, modifier, distance,
    ...(color ? {color} : {})
  };
}

const off = light(0, 0, 0, 5500);

function preset(id, group, name, description, ambient, key, fill = off, rim = off) {
  return {id, group, name, description, rig: {ambient_intensity: ambient, key, fill, rim}};
}

export const diyPresets = [
  preset('camera-soft', '自然与柔光', '干净镜前柔光',
    '使用镜头左前方略高的大柔光箱作主光，右前方用接近日光色温的低强度补光。提亮眼神和肤色，保留正常下颌轮廓。',
    .20, light(-18, 14, .43, 5500), light(30, -10, .24, 5500)),
  preset('chin-fill', '自然与柔光', '下颌柔和补光',
    '主光从画面左前方低角度投射，镜头正前方略下用暖白大柔光箱轻柔补亮下巴底下和上颈。保留下颌过渡与面颊层次。',
    .20, light(-25, 12, .23, 5000), light(0, -28, .29, 5000)),
  preset('overcast-window', '自然与柔光', '阴天窗边',
    '用来自画面左侧的宽幅偏冷窗光和轻微正面反光，压低高光，保持背景安静、皮肤过渡柔和。',
    .27, light(-34, 16, .43, 7100, {distance:1.32}), light(28, -4, .17, 5800)),
  preset('golden-rim', '金光与暖调', '金色逆光',
    '从人物后侧打入金琥珀色逆光，让发丝、耳侧与肩线形成金色轮廓。脸前用暖白柔光，保留眼睛和肤色细节。背景可以有温和的金色光晕。',
    .16, light(-18, 12, .30, 4900), light(20, -12, .18, 5200), light(-125, 32, 1.55, 3200, {color:'#ffc567', modifier:stripbox, distance:.80})),
  preset('amber-cafe', '金光与暖调', '暖咖啡厅',
    '以琥珀色侧前光营造咖啡厅的暖调，用柔和中性补光留住脸部细节。背景整体稍暗，只有可见灯具和光边带明显暖色。',
    .12, light(-44, 18, .69, 3500), light(23, -12, .25, 5200), light(106, 18, .55, 3500, {color:'#ffc484', modifier:stripbox})),
  preset('candle-dusk', '金光与暖调', '烛光微醺',
    '从画面左前方偏低的位置打入柔和烛光，保持背景低照度。脸旁有微暖反光，阴影层次清晰，亮部避免过曝。',
    .05, light(-32, -13, .79, 2600, {color:'#ffbb78', distance:.86}), light(18, -10, .14, 4700)),
  preset('rose-soft', '金光与暖调', '玫瑰柔光',
    '主光用带浅粉的柔光，布景呈柔和玫瑰色。给正脸留少量中性补光，保持眼白、唇色和肤色自然。',
    .20, light(-27, 18, .62, 5200, {color:'#ffc0d1'}), light(22, -10, .24, 5400), light(104, 22, .68, 5300, {color:'#ff97bc', modifier:stripbox})),
  preset('violet-stage', '舞台与氛围光', '蓝紫舞台',
    '左前方用柔紫灯，右后方用蓝色轮廓光。给人脸留少量中性正面补光，维持眼神、服装和麦克风的质感。',
    .09, light(-33, 21, .72, 5500, {color:'#d796ff'}), light(12, -12, .27, 5500), light(106, 20, 1.22, 6800, {color:'#7194ff', modifier:stripbox})),
  preset('teal-amber', '舞台与氛围光', '青橙冷暖双色',
    '暖琥珀主光落在画面左前侧的脸和肩，青色从右侧掠过边缘。中间柔和过渡，保留清晰的五官和自然肤色。',
    .10, light(-40, 16, .61, 4500, {color:'#ffcc9b'}), light(30, -6, .21, 5600), light(100, 18, 1.27, 6900, {color:'#65e5ff', modifier:stripbox})),
  preset('neon-red-blue', '舞台与氛围光', '红蓝霓虹',
    '画面左侧用红粉色灯，右侧用钴蓝灯，脸上有红蓝分区。轻微中性反射保住眼神和轮廓，整体偏暗。',
    .08, light(-46, 17, .77, 5000, {color:'#ff7193'}), light(54, -4, .75, 6500, {color:'#7e9eff'}), light(122, 28, .95, 6800, {color:'#947bff', modifier:stripbox})),
  preset('ice-blue', '舞台与氛围光', '冰蓝月光',
    '从右侧打入低饱和冰蓝光，肩和发丝带冷色高光，左前方保留少量中性补光。深色区域偏冷且有细节。',
    .10, light(48, 24, .72, 8000, {color:'#a0cfff'}), light(-20, -12, .2, 5700), light(118, 30, .75, 8800, {color:'#6e9aff', modifier:stripbox})),
  preset('concert-beam', '舞台与氛围光', '舞台聚光',
    '用从前上方落下的聚光灯照亮脸和肩，背景低亮度。侧后有浅洋红灯勾边，正面少量柔光保住下巴和眼窝的细节。',
    .04, light(-12, 40, 1.04, 5200, {modifier:spotlight, distance:1.30}), light(0, -18, .25, 5100), light(103, 24, .88, 6000, {color:'#f39ccc', modifier:stripbox})),
];

export const lightingDraftKey = 'portrait-studio.lighting-draft';

export function renderLightingOptions(select, entries) {
  const groups = new Map();
  for (const {group, name, id} of entries) {
    if (!groups.has(group)) {
      const element = document.createElement('optgroup');
      element.label = group;
      select.append(element);
      groups.set(group, element);
    }
    groups.get(group).append(new Option(name, id));
  }
}
