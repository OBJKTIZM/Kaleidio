// GLSL: the mirror ray tracer and the fragment shaders built on it.

const TRACE = /* glsl */`
uniform vec3 uN[5];
uniform float uC[5];
uniform int uRearSphere;
uniform float uRearR;
uniform vec3 uRearO, uRearU, uRearV, uRearN; uniform float uRearS, uRearD;
uniform vec3 uFrontO, uFrontU, uFrontV; uniform float uFrontS;
uniform float uTime, uRefl, uSeams, uMaxRefl;
uniform int uObject, uFront, uView;
uniform sampler2D uImg; uniform float uImgAspect;
uniform vec3 uEdgeCol, uEdgeMask; uniform float uEdgeW;
uniform vec3 uSlotN[3]; uniform float uSlotC[3]; uniform vec3 uSlotMask, uSlotCol;
uniform int uSlotSphere, uSlotDome; uniform float uSlotR, uSlotHW;
uniform int uLiquid; uniform vec3 uLiquidCol; uniform sampler2D uWave; uniform float uWaveH, uMM;
#define MAXB 96

float h1(float n){ return fract(sin(n * 127.1) * 43758.5453); }
vec3 pal(float t){ return 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + t)); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float sdTri(vec2 p, float r){
  const float k = 1.7320508;
  p.x = abs(p.x) - r; p.y = p.y + r / k;
  if (p.x + k * p.y > 0.) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.;
  p.x -= clamp(p.x, -2. * r, 0.);
  return -length(p) * sign(p.y);
}

vec3 glassPieces(vec2 uv){
  uv = rot(uTime * 0.12) * uv;
  vec3 c = vec3(1.0, 0.97, 0.92);
  for (int i = 0; i < 14; i++) {
    float fi = float(i);
    vec2 ctr = vec2(h1(fi + 1.3), h1(fi + 7.7)) * 1.6 - 0.8;
    ctr += 0.12 * vec2(sin(uTime * 0.3 + fi), cos(uTime * 0.23 + fi * 1.7));
    float r = 0.10 + 0.22 * h1(fi + 3.1);
    vec2 q = rot(fi + uTime * 0.4 * (h1(fi + 9.) - 0.5)) * (uv - ctr);
    float k = h1(fi + 5.5), d;
    if (k < 0.4) d = length(q) - r;
    else if (k < 0.75) { vec2 b = abs(q) - vec2(r, r * 0.35); d = length(max(b, 0.)) + min(max(b.x, b.y), 0.); }
    else d = sdTri(q, r * 0.8);
    float a = smoothstep(0.012, -0.012, d);
    vec3 tint = mix(pal(h1(fi + 11.)), vec3(1.), 0.15);
    c *= mix(vec3(1.), tint, a * 0.85);
    c *= 1.0 - 0.55 * smoothstep(0.012, 0.0, abs(d));
  }
  return c;
}

vec3 testGrid(vec2 uv){
  vec3 quad = uv.x > 0. ? (uv.y > 0. ? vec3(1., .35, .3) : vec3(.3, .55, 1.))
                        : (uv.y > 0. ? vec3(.35, .9, .45) : vec3(1., .85, .3));
  vec2 g = fract(uv * 5.);
  float chk = mod(floor(uv.x * 5.) + floor(uv.y * 5.), 2.);
  float dl = min(min(g.x, 1. - g.x), min(g.y, 1. - g.y));
  vec3 c = quad * (0.65 + 0.35 * chk);
  return mix(c, vec3(0.05), smoothstep(0.06, 0.0, dl));
}

// White plate with a line just inside the triangle window; its reflections trace the solid's edges.
vec3 edgeOutline(vec3 p){
  float m = 1e9;
  float line = 0., aa = 0.0015;
  for (int k = 0; k < 3; k++) {
    float d = dot(uN[k], p) / length(p);
    m = min(m, d);
    line = max(line, uEdgeMask[k] * smoothstep(uEdgeW + aa, uEdgeW - aa, d));
  }
  if (m < 0.) return vec3(0.97, 0.96, 0.94);   // outside the window (device view only)
  return mix(vec3(1.), uEdgeCol, line);
}

// Wave slope at p, as the surface normal facing into the chamber (liquid only).
vec3 liquidNormal(vec3 p){
  vec2 uv = vec2(dot(p - uRearO, uRearU), dot(p - uRearO, uRearV)) / uRearS;
  vec2 s = (textureLod(uWave, uv * 0.5 + 0.5, 0.).rg - 0.502) * 1.2;
  return normalize(uN[3] - s.x * uRearU - s.y * uRearV);
}

// Light through a wavy surface gathers under the crests and spreads under the troughs: the shimmering
// bright web you see in a pool. Positive under a crest.
float caustic(vec3 p){
  vec2 uv = vec2(dot(p - uRearO, uRearU), dot(p - uRearO, uRearV)) / uRearS * 0.5 + 0.5;
  const float e = 1.5 / 64.;
  float div = textureLod(uWave, uv + vec2(e, 0.), 0.).r - textureLod(uWave, uv - vec2(e, 0.), 0.).r
            + textureLod(uWave, uv + vec2(0., e), 0.).g - textureLod(uWave, uv - vec2(0., e), 0.).g;
  return -div * 1.8;
}

// Dyed liquid seen along tr below its surface: rich and dark where it's deep in the tip, pale where it
// thins out over the mirrors, with a bright meniscus line where it climbs each mirror.
vec3 liquidBody(vec3 p, vec3 tr){
  float L = 1e9, m = 1e9;
  for (int k = 0; k < 3; k++) {
    float a = dot(uN[k], p), b = dot(uN[k], tr);
    if (b < 0.) L = min(L, -a / b);
    m = min(m, a / length(p));
  }
  float T = exp(-L / (28. * uMM));
  vec3 c = mix(uLiquidCol * 0.3, mix(uLiquidCol, vec3(1.), 0.25), T);
  c *= 1. + clamp(caustic(p), -0.25, 0.6) * (0.4 + 0.6 * T);
  return c + vec3(0.45) * smoothstep(0.0045, 0.0015, m);
}
vec3 liquidColor(vec3 p){ return liquidBody(p, -uN[3]); }

vec3 objectColor(vec3 p){
  if (uLiquid == 1) return liquidColor(p);
  if (uObject == 3) return edgeOutline(p);
  vec3 q = p;
  if (uRearSphere == 1) q = p * (uRearD / dot(p, uRearN));   // central projection onto the plane
  vec2 uv = vec2(dot(q - uRearO, uRearU), dot(q - uRearO, uRearV)) / uRearS;
  if (uObject == 1) return testGrid(uv);
  if (uObject == 2) return texture(uImg, vec2(uv.x / uImgAspect, -uv.y) * 0.5 + 0.5).rgb;
  return glassPieces(uv);
}

// glow > 0 when seen reflected in the liquid: the room light is far brighter than the dyed liquid
vec3 frontColor(vec3 p, float glow){
  if (uFront == 0) return vec3(0.012);
  vec2 uv = vec2(dot(p - uFrontO, uFrontU), dot(p - uFrontO, uFrontV)) / uFrontS;
  float r = length(uv);
  return mix(vec3(0.92, 0.9, 0.86), vec3(0.45, 0.5, 0.6), smoothstep(0.0, 1.1, r)) * 0.8
       * (1. + glow * (0.8 + 2.5 * smoothstep(0.5, 0.15, r)));
}

float seam(vec3 p){
  float m = 1e9;
  for (int k = 0; k < 3; k++) m = min(m, abs(dot(uN[k], p)) / length(p));
  return smoothstep(0.004, 0.0015, m);
}

// Offset across the slot on mirror k, in half-widths (|x| < 1 is inside the hole).
float slotX(int k, vec3 p){
  if (uSlotMask[k] < 0.5) return 2.;
  float d = uSlotSphere == 1 ? length(p) - uSlotR : dot(uSlotN[k], p) - uSlotC[k];
  return d / uSlotHW;
}
vec3 slotColor(float x){
  if (uSlotDome == 0) return uSlotCol;
  float h = sqrt(max(0., 1. - x * x));   // clear half-dome over the hole: reads as a glass rod
  return uSlotCol * (0.3 + 0.7 * h) + vec3(0.55) * pow(max(0., 1. - abs(x + 0.35) * 2.6), 3.);
}

// Wave height above the level plane at p (liquid only).
float waveH(vec3 p){
  vec2 uv = vec2(dot(p - uRearO, uRearU), dot(p - uRearO, uRearV)) / uRearS;
  return (textureLod(uWave, uv * 0.5 + 0.5, 0.).b - 0.502) * 2. * uWaveH;
}

vec3 ramp(float t){  // bounce-count colour ramp
  return mix(mix(vec3(.1, .1, .35), vec3(.1, .7, .7), clamp(t * 2., 0., 1.)),
             vec3(1., .85, .2), clamp(t * 2. - 1., 0., 1.));
}

vec3 trace(vec3 ro, vec3 rd){
  float energy = 1., glow = 0.; vec3 acc = vec3(0.); int last = -1;
  for (int b = 0; b < MAXB; b++) {
    float tMin = 1e9, tOther = 1e9; int hit = -1, hitOther = -1;
    bool waves = uLiquid == 1 && uWaveH > 0.;
    for (int k = 0; k < 5; k++) {
      if (k == 3 && uRearSphere == 1) continue;
      float dn = dot(uN[k], rd);
      if (dn < -1e-7) {
        float c = k == 3 && waves ? uC[3] + uWaveH : uC[k];   // liquid: first meet the wave crests' envelope
        float t = (c - dot(uN[k], ro)) / dn;
        if (k == 3 && waves && dot(uN[3], ro) < c) t = 2e-5;   // bounced off a mirror inside the wave band
        // the plane just left can't be hit again; any other may be hit at once (a ray into a corner
        // where two mirrors meet bounces off both at the same point)
        float tLo = k == 3 || k == last ? 1e-5 : -1e-6;
        if (t > tLo && t < tMin) { tMin = t; hit = k; }
        if (k != 3 && t > tLo && t < tOther) { tOther = t; hitOther = k; }
      }
    }
    if (hit == 3 && waves) {
      // march down through the wave band to the actual surface; if a mirror comes first, bounce off it
      float dn = dot(uN[3], rd), t0 = tMin, t1 = min(tOther, (uC[3] - uWaveH - dot(uN[3], ro)) / dn);
      float tPrev = t0, tHit = -1.;
      for (int i = 1; i <= 28; i++) {
        float t = mix(t0, t1, float(i) / 28.);
        vec3 q = ro + rd * t;
        if (dot(uN[3], q) - uC[3] <= waveH(q)) {
          float a = tPrev, bb = t;
          for (int r = 0; r < 5; r++) { float m = 0.5 * (a + bb); vec3 qm = ro + rd * m; if (dot(uN[3], qm) - uC[3] <= waveH(qm)) bb = m; else a = m; }
          tHit = bb; break;
        }
        tPrev = t;
      }
      if (tHit > 0.) tMin = tHit; else { tMin = tOther; hit = hitOther; }
    }
    if (uRearSphere == 1) {   // chamber lies outside the sphere: exit when entering it
      float bb = dot(ro, rd), cc = dot(ro, ro) - uRearR * uRearR, disc = bb * bb - cc;
      if (disc > 0.) { float t = -bb - sqrt(disc); if (t > 1e-5 && t < tMin) { tMin = t; hit = 3; } }
    }
    if (hit < 0) return acc;
    vec3 p = ro + rd * tMin;
    if (hit < 3) {
      float sx = slotX(hit, p);
      if (abs(sx) < 1.) return uView == 1 ? ramp(float(b) / uMaxRefl) : acc + slotColor(sx) * energy;
      rd = reflect(rd, uN[hit]); ro = p; energy *= uRefl; last = hit; continue;
    }
    if (uView == 1) return ramp(float(b) / uMaxRefl);
    if (hit == 3 && uLiquid == 1) {
      // part of the light comes from inside the dyed liquid, the rest is the chamber reflected in its surface
      vec3 nW = liquidNormal(p);
      float ci = clamp(-dot(rd, nW), 0., 1.), F = 0.07 + 0.93 * pow(1. - ci, 5.);
      vec3 body = mix(liquidBody(p, refract(rd, nW, 0.75)), vec3(0.02), uSeams * seam(p));
      acc += body * energy * (1. - F);
      vec3 r = reflect(rd, nW);
      if (dot(r, uN[3]) <= 0.) return acc;
      ro = p; rd = r; energy *= F; glow = 1.; last = 3; continue;
    }
    vec3 c = hit == 3 ? objectColor(p) : frontColor(p, glow);
    c = mix(c, vec3(0.02), uSeams * seam(p) * (1. - glow));   // outlines aren't real: none in reflections
    return acc + c * energy;
  }
  return uView == 1 ? vec3(1., 0., 1.) : acc;
}
`;

export const EYE_FS = TRACE + /* glsl */`
uniform vec2 uRes;
uniform vec3 uEye, uFw, uRight, uUp;
uniform float uTanHalf;
void main(){
  vec3 acc = vec3(0.);
  for (int sy = 0; sy < 2; sy++) for (int sx = 0; sx < 2; sx++) {
    vec2 px = gl_FragCoord.xy + (vec2(sx, sy) + 0.5) / 2. - 0.5;
    vec2 ndc = (2. * px - uRes) / uRes.y;
    vec3 rd = normalize(uFw + ndc.x * uTanHalf * uRight + ndc.y * uTanHalf * uUp);
    acc += trace(uEye, rd);
  }
  gl_FragColor = vec4(clamp(acc / 4., 0., 1.), 1.);
}`;

// Device meshes are built in mirror-geometry space, so vLocal is directly usable by trace().
export const LOCAL_VS = /* glsl */`
varying vec3 vLocal;
void main(){ vLocal = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export const WINDOW_FS = TRACE + /* glsl */`
uniform vec3 uCamLocal;
varying vec3 vLocal;
void main(){ gl_FragColor = vec4(clamp(trace(vLocal, normalize(vLocal - uCamLocal)), 0., 1.), 1.); }`;

export const OBJECT_FS = TRACE + /* glsl */`
varying vec3 vLocal;
void main(){
  vec3 c = objectColor(vLocal);
  if (!gl_FrontFacing) c = mix(c, vec3(0.97, 0.96, 0.94), 0.35);   // seen from behind, through the frosting
  gl_FragColor = vec4(c, 1.);
}`;
