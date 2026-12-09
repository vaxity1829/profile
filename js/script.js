(function () {
  'use strict';

  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  var NEAR = 200;
  var RANGE = 280;
  var REACH = 7;
  var FAR = 420;
  var MAGNET = 190;
  var MAX_PULL = 11;
  var MAX_BLOB = 16;
  var PRESS_SCALE = 0.93;

  var REST_SIGMA = 7.5;
  var PEAK_SIGMA = 15;
  var RIM_AT_11 = 0.1;

  var FILL = [98, 72, 186];
  var SHADOW_DY = 8;
  var SHADOW_ALPHA = 0.5;
  var RIM_ALPHA = 0.32;
  var GLOSS_ALPHA = 0.26;
  var GLOSS_RX = 140;
  var GLOSS_RY = 38;
  var GLOW_RADIUS = 150;
  var START_SCALE = 0.7;
  var GL_GRID_SCALE = 0.6;
  var MAX_OUTPUT_RATIO = 3;
  var MIN_SCALE = 0.45;
  var SLOW_FRAME_MS = 9;
  var GL_MIN_SCALE = 0.35;
  var ADAPT_DELAY_MS = 2500;
  var adaptAfter = Infinity;
  function armAdapt() { adaptAfter = performance.now() + ADAPT_DELAY_MS; }
  if (document.readyState === 'complete') armAdapt(); else window.addEventListener('load', armAdapt);

  function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }
  function smoothstep(t) { return t * t * (3 - 2 * t); }
  function createSpring(value) { return { x: value, v: 0 }; }
  function stepSpring(s, target, stiffness, damping, dt) {
    s.v += (stiffness * (target - s.x) - damping * s.v) * dt;
    s.x += s.v * dt;
  }
  function isAtRest(s, target, eps) {
    return Math.abs(target - s.x) < eps && Math.abs(s.v) < eps * 6;
  }

  var pointers = (function () {
    var points = {};
    var listeners = [];
    var queued = 0;

    function flush() {
      queued = 0;
      for (var i = 0; i < listeners.length; i++) listeners[i](points);
    }
    function queue() {
      if (!queued) queued = requestAnimationFrame(flush);
    }
    function setMouse(e) {
      if (e.pointerType === 'touch' || !finePointer.matches) return;
      points.mouse = { x: e.clientX, y: e.clientY };
      queue();
    }
    function syncTouches(e) {
      var seen = {}, i, key;
      for (i = 0; i < e.touches.length; i++) {
        var touch = e.touches[i];
        var id = 't' + touch.identifier;
        seen[id] = true;
        points[id] = { x: touch.clientX, y: touch.clientY };
      }
      for (key in points) if (key !== 'mouse' && !seen[key]) delete points[key];
      queue();
    }

    if (!reducedMotion) {
      window.addEventListener('pointermove', setMouse, { passive: true });
      window.addEventListener('pointerdown', setMouse, { passive: true });
      window.addEventListener('pointerout', function (e) {
        if (e.pointerType === 'touch' || e.relatedTarget) return;
        delete points.mouse;
        queue();
      }, { passive: true });
      ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (type) {
        window.addEventListener(type, syncTouches, { passive: true });
      });
      window.addEventListener('blur', function () { points = {}; queue(); });
    }

    return { subscribe: function (fn) { listeners.push(fn); } };
  })();

  var engine = (function () {
    var active = [];
    var fields = [];
    var frame = 0;
    var lastTime = 0;

    function loop(now) {
      frame = 0;
      var dt = lastTime ? Math.min((now - lastTime) / 1000, 0.032) : 0.016;
      lastTime = now;

      var next = [];
      for (var i = 0; i < active.length; i++) {
        var button = active[i];
        button.queued = false;
        var keep = false;
        try {
          keep = button.update(dt);
        } catch (err) {
          button.fail();
        }
        if (keep) { button.queued = true; next.push(button); }
      }
      active = next;

      var pending = false;
      for (var f = 0; f < fields.length; f++) {
        if (fields[f].dirty) fields[f].draw();
        if (fields[f].dirty) pending = true;
      }
      if (active.length || pending) frame = requestAnimationFrame(loop);
      else lastTime = 0;
    }

    return {
      addField: function (field) { fields.push(field); },
      busy: function () { return frame !== 0; },
      wake: function () { if (!frame) frame = requestAnimationFrame(loop); },
      schedule: function (button) {
        if (!button.queued) { button.queued = true; active.push(button); }
        if (!frame) frame = requestAnimationFrame(loop);
      }
    };
  })();

  function boxRadii(sigma, passes) {
    var ideal = Math.sqrt(12 * sigma * sigma / passes + 1);
    var lower = Math.floor(ideal);
    if (lower % 2 === 0) lower--;
    var upper = lower + 2;
    var lowerCount = Math.round((12 * sigma * sigma - passes * lower * lower - 4 * passes * lower - 3 * passes) / (-4 * lower - 4));
    var radii = [];
    for (var i = 0; i < passes; i++) radii.push(((i < lowerCount ? lower : upper) - 1) / 2);
    return radii;
  }

  function blurRows(src, dst, width, height, radius) {
    var weight = 1 / (radius * 2 + 1);
    for (var y = 0; y < height; y++) {
      var row = y * width;
      var sum = 0;
      for (var x = 0; x <= radius && x < width; x++) sum += src[row + x];
      for (x = 0; x < width; x++) {
        dst[row + x] = sum * weight;
        var enter = x + radius + 1;
        var leave = x - radius;
        sum += (enter < width ? src[row + enter] : 0) - (leave >= 0 ? src[row + leave] : 0);
      }
    }
  }

  function blurColumns(src, dst, width, height, radius) {
    var weight = 1 / (radius * 2 + 1);
    for (var x = 0; x < width; x++) {
      var sum = 0;
      for (var y = 0; y <= radius && y < height; y++) sum += src[y * width + x];
      for (y = 0; y < height; y++) {
        dst[y * width + x] = sum * weight;
        var enter = y + radius + 1;
        var leave = y - radius;
        sum += (enter < height ? src[enter * width + x] : 0) - (leave >= 0 ? src[leave * width + x] : 0);
      }
    }
  }

  var VERTEX_SOURCE = 'attribute vec2 aPosition; void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }';
  var FRAGMENT_SOURCE = [
    '#ifdef GL_FRAGMENT_PRECISION_HIGH',
    'precision highp float;',
    '#else',
    'precision mediump float;',
    '#endif',
    'uniform sampler2D uField;',
    'uniform vec2 uOutput;',
    'uniform vec2 uCss;',
    'uniform float uShadowDy;',
    'uniform float uRimThreshold;',
    'uniform float uCount;',
    'uniform vec3 uFill;',
    'uniform vec4 uGlow[2];',
    'uniform vec4 uGloss[2];',
    'void main() {',
    '  vec2 position = vec2(gl_FragCoord.x, uOutput.y - gl_FragCoord.y) / uOutput * uCss;',
    '  vec2 uv = position / uCss;',
    '  float field = texture2D(uField, uv).r;',
    '  float shadowField = texture2D(uField, uv - vec2(0.0, uShadowDy / uCss.y)).r;',
    '  float shape = clamp(26.0 * field - 11.0, 0.0, 1.0);',
    '  float inner = clamp(26.0 * field - uRimThreshold, 0.0, 1.0);',
    '  float rim = ' + RIM_ALPHA + ' * shape * (1.0 - inner);',
    '  float shadow = ' + SHADOW_ALPHA + ' * shadowField;',
    '  float alpha = shape + shadow * (1.0 - shape);',
    '  vec3 color = uFill * shape;',
    '  float keep = 1.0 - rim;',
    '  alpha = rim + alpha * keep;',
    '  color = vec3(rim) + color * keep;',
    '  if (shape > 0.0) {',
    '    float mask = 0.0;',
    '    for (int i = 0; i < 2; i++) {',
    '      if (float(i) >= uCount) break;',
    '      float glow = 0.0;',
    '      if (uGlow[i].z > 0.002) {',
    '        float distance = length(position - uGlow[i].xy) / uGlow[i].w;',
    '        glow = uGlow[i].z * clamp(1.0 - distance, 0.0, 1.0);',
    '      }',
    '      vec2 e = (position - uGloss[i].xy) / uGloss[i].zw;',
    '      float gloss = ' + GLOSS_ALPHA + ' * clamp(1.0 - length(e), 0.0, 1.0);',
    '      float one = glow + gloss - glow * gloss;',
    '      mask = mask + one - mask * one;',
    '    }',
    '    float highlight = shape * mask;',
    '    alpha = highlight + alpha * (1.0 - highlight);',
    '    color = vec3(highlight) + color * (1.0 - highlight);',
    '  }',
    '  gl_FragColor = vec4(color, alpha);',
    '}'
  ].join('\n');

  function createGLPresenter(canvas) {
    var gl = canvas.getContext('webgl', {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false
    });
    if (!gl) return null;

    var presenter = { gl: gl, ready: false };
    var program, texture, uniforms;

    function compile(type, source) {
      var shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    }

    function init() {
      var vertex = compile(gl.VERTEX_SHADER, VERTEX_SOURCE);
      var fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
      if (!vertex || !fragment) return false;
      program = gl.createProgram();
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
      gl.useProgram(program);

      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      var position = gl.getAttribLocation(program, 'aPosition');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

      uniforms = {};
      ['uField', 'uOutput', 'uCss', 'uShadowDy', 'uRimThreshold', 'uCount', 'uFill', 'uGlow', 'uGloss'].forEach(function (name) {
        uniforms[name] = gl.getUniformLocation(program, name);
      });
      gl.uniform1i(uniforms.uField, 0);
      gl.uniform3f(uniforms.uFill, FILL[0] / 255, FILL[1] / 255, FILL[2] / 255);
      gl.clearColor(0, 0, 0, 0);
      return true;
    }

    presenter.init = function () { presenter.ready = init(); return presenter.ready; };
    presenter.draw = function (bytes, gridWidth, gridHeight, params) {
      if (!presenter.ready || gl.isContextLost()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gridWidth, gridHeight, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, bytes);
      gl.uniform2f(uniforms.uOutput, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uCss, params.cssWidth, params.cssHeight);
      gl.uniform1f(uniforms.uShadowDy, SHADOW_DY);
      gl.uniform1f(uniforms.uRimThreshold, params.rimThreshold);
      gl.uniform1f(uniforms.uCount, params.glow.length / 4);
      var glow = new Float32Array(8), gloss = new Float32Array(8);
      glow.set(params.glow); gloss.set(params.gloss);
      gl.uniform4fv(uniforms.uGlow, glow);
      gl.uniform4fv(uniforms.uGloss, gloss);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); presenter.ready = false; });
    canvas.addEventListener('webglcontextrestored', function () { presenter.init(); presenter.onRestore(); });

    return presenter.init() ? presenter : null;
  }

  function createField(el) {
    function createCanvas() {
      var element = document.createElement('canvas');
      element.setAttribute('aria-hidden', 'true');
      el.appendChild(element);
      return element;
    }
    var canvas = createCanvas();
    var presenter = createGLPresenter(canvas);
    var context = null;
    if (!presenter) {
      canvas.remove();
      canvas = createCanvas();
      context = canvas.getContext('2d');
    }
    var bytes = null;

    var members = [];
    var scale = presenter ? GL_GRID_SCALE : START_SCALE;
    var sigma = Number(el.dataset.sigma) || 11;
    var width = 0, height = 0;
    var coverage = null, scratch = null, image = null;
    var cost = 0, slowFrames = 0;

    var field = { el: el, dirty: true };

    function resize() {
      var rect = el.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width * scale));
      height = Math.max(1, Math.round(rect.height * scale));
      coverage = new Float32Array(width * height);
      scratch = new Float32Array(width * height);
      if (presenter) {
        var ratio = Math.min(window.devicePixelRatio || 1, MAX_OUTPUT_RATIO);
        canvas.width = Math.max(1, Math.round(rect.width * ratio));
        canvas.height = Math.max(1, Math.round(rect.height * ratio));
        bytes = new Uint8Array(width * height);
        field.cssWidth = rect.width;
        field.cssHeight = rect.height;
      } else {
        canvas.width = width;
        canvas.height = height;
        image = context.createImageData(width, height);
      }
      field.dirty = true;
      engine.wake();
    }

    function splat(circles, count) {
      for (var c = 0; c < count; c++) {
        var cx = circles[c * 3] * scale, cy = circles[c * 3 + 1] * scale, r = circles[c * 3 + 2] * scale;
        if (r < 0.2) continue;
        var x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(width - 1, Math.ceil(cx + r + 1));
        var y0 = Math.max(0, Math.floor(cy - r - 1)), y1 = Math.min(height - 1, Math.ceil(cy + r + 1));
        for (var y = y0; y <= y1; y++) {
          var dy = y + 0.5 - cy;
          for (var x = x0; x <= x1; x++) {
            var dx = x + 0.5 - cx;
            var value = r - Math.sqrt(dx * dx + dy * dy) + 0.5;
            if (value <= 0) continue;
            if (value > 1) value = 1;
            var index = y * width + x;
            if (value > coverage[index]) coverage[index] = value;
          }
        }
      }
    }

    function blur() {
      var radii = boxRadii(Math.max(sigma * scale, 0.5), 3);
      var a = coverage, b = scratch, tmp;
      for (var i = 0; i < 3; i++) { blurRows(a, b, width, height, radii[i]); tmp = a; a = b; b = tmp; }
      for (i = 0; i < 3; i++) { blurColumns(a, b, width, height, radii[i]); tmp = a; a = b; b = tmp; }
    }

    function present() {
      var length = width * height;
      for (var i = 0; i < length; i++) {
        var value = coverage[i] * 255 + 0.5;
        bytes[i] = value > 255 ? 255 : value;
      }
      var glow = [], gloss = [];
      for (var m = 0; m < members.length && m < 2; m++) {
        var shine = members[m].shine;
        glow.push(shine.gx, shine.gy, shine.ga, GLOW_RADIUS);
        gloss.push(shine.lx, shine.ly, GLOSS_RX, GLOSS_RY);
      }
      presenter.draw(bytes, width, height, {
        cssWidth: field.cssWidth, cssHeight: field.cssHeight,
        rimThreshold: 11 + 26 * RIM_AT_11 * 11 / sigma, glow: glow, gloss: gloss
      });
    }

    function shade() {
      var rimThreshold = 11 + 26 * RIM_AT_11 * 11 / sigma;
      var shadowRows = Math.round(SHADOW_DY * scale);
      var out = image.data;
      var shines = [];
      for (var m = 0; m < members.length; m++) {
        var shine = members[m].shine;
        shines.push({
          gx: shine.gx * scale, gy: shine.gy * scale, glow: shine.ga, glowRadius: GLOW_RADIUS * scale,
          lx: shine.lx * scale, ly: shine.ly * scale, rx: GLOSS_RX * scale, ry: GLOSS_RY * scale
        });
      }

      for (var y = 0; y < height; y++) {
        for (var x = 0; x < width; x++) {
          var index = y * width + x;
          var o = index * 4;
          var blurred = coverage[index];
          var shadowSource = y >= shadowRows ? coverage[index - shadowRows * width] : 0;
          if (blurred < 0.004 && shadowSource < 0.004) { out[o + 3] = 0; continue; }

          var shape = 26 * blurred - 11;
          shape = shape < 0 ? 0 : shape > 1 ? 1 : shape;
          var inner = 26 * blurred - rimThreshold;
          inner = inner < 0 ? 0 : inner > 1 ? 1 : inner;
          var rim = RIM_ALPHA * shape * (1 - inner);
          var shadow = SHADOW_ALPHA * shadowSource;

          var alpha = shape + shadow * (1 - shape);
          var red = FILL[0] * shape, green = FILL[1] * shape, blue = FILL[2] * shape;
          var keep = 1 - rim;
          alpha = rim + alpha * keep;
          red = 255 * rim + red * keep; green = 255 * rim + green * keep; blue = 255 * rim + blue * keep;

          if (shape > 0) {
            var mask = 0;
            for (m = 0; m < shines.length; m++) {
              var s = shines[m];
              var glow = 0;
              if (s.glow > 0.002) {
                var gd = Math.sqrt((x - s.gx) * (x - s.gx) + (y - s.gy) * (y - s.gy)) / s.glowRadius;
                if (gd < 1) glow = s.glow * (1 - gd);
              }
              var ex = (x - s.lx) / s.rx, ey = (y - s.ly) / s.ry;
              var ed = Math.sqrt(ex * ex + ey * ey);
              var gloss = ed < 1 ? GLOSS_ALPHA * (1 - ed) : 0;
              var one = glow + gloss - glow * gloss;
              mask = mask + one - mask * one;
            }
            var highlight = shape * mask;
            if (highlight > 0) {
              var under = 1 - highlight;
              alpha = highlight + alpha * under;
              red = 255 * highlight + red * under; green = 255 * highlight + green * under; blue = 255 * highlight + blue * under;
            }
          }

          out[o] = red / alpha;
          out[o + 1] = green / alpha;
          out[o + 2] = blue / alpha;
          out[o + 3] = alpha * 255;
        }
      }
    }

    field.addMember = function (count) {
      var member = {
        circles: new Float32Array((count + 2) * 3), count: 0,
        shine: { gx: 0, gy: 0, ga: 0, lx: 0, ly: 0 }
      };
      members.push(member);
      return member;
    };
    field.setSigma = function (value) {
      sigma = value;
      field.dirty = true;
      engine.wake();
    };
    field.draw = function () {
      var started = performance.now();
      coverage.fill(0);
      for (var m = 0; m < members.length; m++) splat(members[m].circles, members[m].count);
      blur();
      if (presenter) {
        present();
      } else {
        shade();
        context.putImageData(image, 0, 0);
      }
      field.dirty = false;

      cost += (performance.now() - started - cost) * 0.1;
      if (performance.now() < adaptAfter) { cost = 0; slowFrames = 0; return; }
      slowFrames = cost > SLOW_FRAME_MS ? slowFrames + 1 : 0;
      var floor = presenter ? GL_MIN_SCALE : MIN_SCALE;
      if (slowFrames > 20 && scale > floor) {
        scale = Math.max(floor, scale - 0.1);
        slowFrames = 0; cost = 0;
        resize();
        field.dirty = true;
      }
    };

    if (presenter) {
      presenter.onRestore = function () { field.dirty = true; engine.wake(); };
    }
    resize();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(el);
    engine.addField(field);
    return field;
  }

  function createButton(btn) {
    var field = fieldsById[btn.dataset.group];
    var label = btn.querySelector('.label');
    var gate = btn.closest('.menu');
    var origin = btn.dataset.origin ? document.getElementById(btn.dataset.origin) : null;
    var frozenBy = btn.dataset.freeze ? document.getElementById(btn.dataset.freeze) : null;

    var perRow = Number(btn.dataset.nodes) || 3;
    var rows = Number(btn.dataset.rows) || 1;
    var count = perRow * rows;
    var nodeRadius = Number(btn.dataset.radius) || btn.offsetHeight / 2;
    var member = field.addMember(count);
    var i;
    btn.classList.add('soft');
    field.el.classList.add('soft');

    var nodes = [];
    for (i = 0; i < count; i++) {
      nodes.push({ x: createSpring(0), y: createSpring(0), s: createSpring(1), targetX: 0, targetY: 0, targetS: 1 });
    }

    var pointer = null;
    var pressed = false;
    var leadX = null, leadY = null, leadScale = createSpring(0);
    var tailX = null, tailY = null, tailScale = createSpring(0);
    var shiftX = createSpring(0), shiftY = createSpring(0);
    var press = createSpring(1);
    var glow = 0;
    var labelAlpha = origin ? 0 : 1;
    var hitX = null, hitY = null;
    var handle = { queued: false, update: update, fail: fail };

    function update(dt) {

      var w = btn.offsetWidth, h = btn.offsetHeight;
      var rect = btn.getBoundingClientRect();
      var fieldRect = field.el.getBoundingClientRect();
      var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      hitX = cx; hitY = cy;
      var baseX = cx - shiftX.x, baseY = cy - shiftY.x;
      if (leadX === null) { leadX = tailX = cx; leadY = tailY = cy; }

      var ox = cx - fieldRect.left, oy = cy - fieldRect.top;
      var scale = press.x;
      var gap = (w - nodeRadius * 2) / (perRow - 1);
      var gapY = rows > 1 ? (h - nodeRadius * 2) / (rows - 1) : 0;
      function restRawX(index) { return nodeRadius + (index % perRow) * gap - w / 2; }
      function restRawY(index) { return rows > 1 ? nodeRadius + Math.floor(index / perRow) * gapY - h / 2 : 0; }
      function restOffset(index) { return restRawX(index) * scale; }
      function restOffsetY(index) { return restRawY(index) * scale; }

      var targetShiftX = 0, targetShiftY = 0, targetLead = 0, near = false;
      var aimX = leadX, aimY = leadY;
      var curX = null, curY = null;

      if (pointer) {
        curX = pointer.x - fieldRect.left;
        curY = pointer.y - fieldRect.top;
        var left = baseX - w / 2, top = baseY - h / 2;
        var outX = pointer.x - clamp(pointer.x, left, left + w);
        var outY = pointer.y - clamp(pointer.y, top, top + h);
        var magnetDist = Math.hypot(outX, outY);
        if (magnetDist < MAGNET) {
          var pull = Math.pow(smoothstep(1 - magnetDist / MAGNET), 0.8);
          targetShiftX = clamp((pointer.x - baseX) * 0.2, -MAX_PULL, MAX_PULL) * pull;
          targetShiftY = clamp((pointer.y - baseY) * 0.2, -MAX_PULL, MAX_PULL) * pull;
        }
        var edgeX = clamp(pointer.x, rect.left, rect.right);
        var edgeY = clamp(pointer.y, rect.top, rect.bottom);
        var dx = pointer.x - edgeX, dy = pointer.y - edgeY;
        var edgeDist = Math.hypot(dx, dy);
        if (edgeDist === 0) {
          aimX = pointer.x; aimY = pointer.y; targetLead = 1; near = true;
        } else if (edgeDist < NEAR) {
          var strength = Math.pow(smoothstep(1 - edgeDist / NEAR), 0.6);
          var offset = Math.min(edgeDist, 6 + MAX_BLOB * strength * 1.35);
          aimX = edgeX + dx / edgeDist * offset;
          aimY = edgeY + dy / edgeDist * offset;
          targetLead = strength; near = true;
        }
      }

      var folded = !!(gate && origin && !gate.classList.contains('open'));
      var originRect = folded ? origin.getBoundingClientRect() : null;
      var slow = folded || !!(frozenBy && frozenBy.classList.contains('open'));
      if (folded) {
        aimX = originRect.left + originRect.width / 2;
        aimY = originRect.top + originRect.height / 2;
        targetLead = 0;
      }

      for (i = 0; i < count; i++) {
        var node = nodes[i];
        node.targetX = 0; node.targetY = 0; node.targetS = 1;
        if (folded) {
          node.targetX = originRect.left + originRect.width / 2 - (cx + restRawX(i));
          node.targetY = originRect.top + originRect.height / 2 - (cy + restRawY(i));
          node.targetS = 0.4;
        } else if (curX !== null) {
          var vx = curX - (ox + restOffset(i)), vy = curY - (oy + restOffsetY(i));
          var distance = Math.hypot(vx, vy) || 1;
          if (distance < RANGE) {
            var influence = Math.pow(smoothstep(1 - distance / RANGE), 0.7);
            var reach = Math.min(distance * 0.75, REACH) * influence;
            node.targetX = vx / distance * reach;
            node.targetY = vy / distance * reach;
            node.targetS = 1 + 0.015 * influence;
          }
        }
      }

      for (var sub = 0; sub < 2; sub++) {
        var d = dt / 2;
        for (i = 0; i < count; i++) {
          var a = nodes[i];
          var col = i % perRow, rowBase = i - col;
          var prev = nodes[rowBase + Math.max(col - 1, 0)], next = nodes[rowBase + Math.min(col + 1, perRow - 1)];
          var far = clamp((Math.hypot(a.targetX - a.x.x, a.targetY - a.y.x) - 12) / 60, 0, 1);
          var stiffness = 230 - 125 * far, damping = 26 - 10 * far;
          a.x.v += (stiffness * (a.targetX - a.x.x) - damping * a.x.v + 90 * ((prev.x.x + next.x.x) / 2 - a.x.x)) * d;
          a.y.v += (stiffness * (a.targetY - a.y.x) - damping * a.y.v + 90 * ((prev.y.x + next.y.x) / 2 - a.y.x)) * d;
        }
        for (i = 0; i < count; i++) {
          var b = nodes[i];
          b.x.x = clamp(b.x.x + b.x.v * d, -400, 400);
          b.y.x = clamp(b.y.x + b.y.v * d, -400, 400);
          stepSpring(b.s, b.targetS, 260, 24, d);
        }
        leadX += (aimX - leadX) * 0.24; leadY += (aimY - leadY) * 0.24;
        stepSpring(leadScale, targetLead, slow ? 100 : 260, slow ? 16 : 22, d);
        tailX += (leadX - tailX) * 0.12; tailY += (leadY - tailY) * 0.12;
        stepSpring(tailScale, leadScale.x * 0.7, slow ? 70 : 140, slow ? 12 : 15, d);
        stepSpring(shiftX, targetShiftX, 170, 17, d);
        stepSpring(shiftY, targetShiftY, 170, 17, d);
        stepSpring(press, pressed ? PRESS_SCALE : 1, 280, 17, d);
      }

      btn.style.transform = 'translate(' + shiftX.x.toFixed(2) + 'px,' + shiftY.x.toFixed(2) + 'px) scale(' + press.x.toFixed(4) + ')';

      var midX = 0, midY = 0, midCount = 0, displaced = 0;
      var circles = member.circles;
      for (i = 0; i < count; i++) {
        var q = nodes[i];
        circles[i * 3] = ox + restOffset(i) + q.x.x;
        circles[i * 3 + 1] = oy + restOffsetY(i) + q.y.x;
        circles[i * 3 + 2] = nodeRadius * q.s.x * scale;
        if (i % perRow > perRow * 0.3 && i % perRow < perRow * 0.7) { midX += q.x.x; midY += q.y.x; midCount++; }
        displaced = Math.max(displaced, Math.hypot(q.x.x, q.y.x) + Math.abs(1 - q.s.x) * 60);
      }

      circles[count * 3] = leadX - fieldRect.left;
      circles[count * 3 + 1] = leadY - fieldRect.top;
      circles[count * 3 + 2] = MAX_BLOB * Math.max(leadScale.x, 0);
      circles[count * 3 + 3] = tailX - fieldRect.left;
      circles[count * 3 + 4] = tailY - fieldRect.top;
      circles[count * 3 + 5] = MAX_BLOB * Math.max(tailScale.x, 0);
      member.count = count + 2;

      var shine = member.shine;
      if (pointer && near) { shine.gx = curX; shine.gy = curY; }
      var glowTarget = near ? 0.13 : 0;
      glow += (glowTarget - glow) * 0.2;
      shine.ga = glow;
      shine.lx = ox + midX / midCount;
      shine.ly = oy - h / 2 * scale + midY / midCount;
      field.dirty = true;

      var labelTarget = 1;
      if (origin) {
        var arrived = 1 - clamp((displaced - 12) / 12, 0, 1);
        labelTarget = folded ? 0 : arrived * arrived;
        labelAlpha += (labelTarget - labelAlpha) * (folded ? 0.5 : 0.35);
        label.style.opacity = labelAlpha.toFixed(3);
      }

      var settled = isAtRest(leadScale, targetLead, 0.004) && isAtRest(tailScale, leadScale.x * 0.7, 0.004) &&
        isAtRest(shiftX, targetShiftX, 0.05) && isAtRest(shiftY, targetShiftY, 0.05) &&
        isAtRest(press, pressed ? PRESS_SCALE : 1, 0.0008) &&
        Math.abs(glowTarget - glow) < 0.002 && Math.abs(labelTarget - labelAlpha) < 0.01 &&
        Math.abs(aimX - leadX) < 0.1 && Math.abs(aimY - leadY) < 0.1 &&
        Math.abs(leadX - tailX) < 0.1 && Math.abs(leadY - tailY) < 0.1;
      for (i = 0; i < count && settled; i++) {
        var z = nodes[i];
        if (!isAtRest(z.x, z.targetX, 0.05) || !isAtRest(z.y, z.targetY, 0.05) || !isAtRest(z.s, z.targetS, 0.002)) settled = false;
      }

      return !settled;
    }

    function fail() {
      btn.classList.remove('soft');
      field.el.classList.remove('soft');
    }
    function schedule() {
      engine.schedule(handle);
    }

    function onPoints(points) {
      if ((gate && !gate.classList.contains('open')) || (frozenBy && frozenBy.classList.contains('open'))) {
        if (pointer) { pointer = null; schedule(); }
        return;
      }
      if (hitX === null) {
        var rect = btn.getBoundingClientRect();
        hitX = rect.left + rect.width / 2;
        hitY = rect.top + rect.height / 2;
      }
      var best = null, bestDist = Infinity, key;
      for (key in points) {
        var dist = Math.hypot(points[key].x - hitX, points[key].y - hitY);
        if (dist < bestDist) { bestDist = dist; best = points[key]; }
      }
      var next = best && bestDist < FAR ? { x: best.x, y: best.y } : null;
      if (next || pointer) { pointer = next; schedule(); }
    }

    function release() { pressed = false; schedule(); }

    if (!reducedMotion) {
      pointers.subscribe(onPoints);
      label.addEventListener('pointerdown', function () { pressed = true; schedule(); });
      label.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { pressed = true; schedule(); }
      });
      label.addEventListener('keyup', release);
      window.addEventListener('pointerup', function () { if (pressed) release(); });
      window.addEventListener('pointercancel', release);
      window.addEventListener('blur', release);
      window.addEventListener('scroll', schedule, { passive: true });
    }
    window.addEventListener('menutoggle', schedule);
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(btn);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
    schedule();
  }

  function initMenu() {
    var menuBtn = document.getElementById('menu-btn');
    var menu = document.getElementById('menu');
    if (!menuBtn || !menu) return;
    var toggle = menuBtn.querySelector('.label');

    var field = fieldsById[menuBtn.dataset.group];
    var rangeFrame = 0, rangeStart = 0;

    function setRange(sigma) {
      field.setSigma(sigma);
    }
    function rangeFrameStep(now) {
      var t = (now - rangeStart) / 900;
      if (t >= 1.5) { rangeFrame = 0; setRange(REST_SIGMA); return; }
      var envelope = t < 0.12 ? t / 0.12 : Math.exp(-(t - 0.12) * 4.2);
      setRange(REST_SIGMA + (PEAK_SIGMA - REST_SIGMA) * envelope);
      rangeFrame = requestAnimationFrame(rangeFrameStep);
    }
    function pulseRange() {
      if (reducedMotion) return;
      rangeStart = performance.now();
      if (!rangeFrame) rangeFrame = requestAnimationFrame(rangeFrameStep);
    }

    function setOpen(open) {
      menu.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      window.dispatchEvent(new Event('menutoggle'));
      pulseRange();
    }

    setRange(REST_SIGMA);
    toggle.addEventListener('click', function () { setOpen(!menu.classList.contains('open')); });
    document.addEventListener('pointerdown', function (e) {
      if (menu.classList.contains('open') && !menu.contains(e.target) && !menuBtn.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && menu.classList.contains('open')) { setOpen(false); toggle.focus(); }
    });
    menu.addEventListener('click', function (e) {
      if (e.target.closest('a')) setOpen(false);
    });
  }

  function loadCursor() {
    if (reducedMotion || !finePointer.matches) return;
    var current = document.currentScript;
    var script = document.createElement('script');
    script.src = current && current.src ? current.src.replace(/[^\/]*$/, 'cursor.js') : 'js/cursor.js';
    document.body.appendChild(script);
  }

  function initLoader() {
    var root = document.documentElement;
    var loader = document.getElementById('loader');
    var fill = document.getElementById('loader-fill');
    if (!loader || !fill) return;

    var total = 4;
    var done = 0;
    var finished = false;

    function finish() {
      if (finished) return;
      finished = true;
      fill.style.width = '100%';
      loader.setAttribute('aria-valuenow', '100');
      setTimeout(function () { root.classList.add('loaded'); }, reducedMotion ? 0 : 380);
    }
    function step() {
      if (finished) return;
      done++;
      var percent = Math.round(done / total * 100);
      fill.style.width = percent + '%';
      loader.setAttribute('aria-valuenow', String(percent));
      if (done >= total) finish();
    }
    function onImage(url) {
      var img = new Image();
      img.onload = img.onerror = step;
      img.src = url;
    }

    var avatar = document.querySelector('.avatar img');
    if (avatar && !avatar.complete) {
      avatar.addEventListener('load', step);
      avatar.addEventListener('error', step);
    } else {
      step();
    }

    var banner = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(document.querySelector('.banner')).backgroundImage);
    if (banner) onImage(banner[1]); else step();

    if (document.fonts && document.fonts.ready) document.fonts.ready.then(step); else step();

    if (document.readyState === 'complete') step();
    else window.addEventListener('load', step);

    setTimeout(finish, 5000);
  }

  function initAscii() {
    var canvas = document.getElementById('ascii');
    var ctx = canvas && canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;

    var CELL_W = 9, CELL_H = 15, FONT_PX = 13;
    var RAMP = ['.', ',', ':', ';', '!', '~', '+', '=', 'x', 'o', 'X', '#'];
    var LEVELS = RAMP.length;
    var THRESHOLD = 0.2, CEILING = 1.5;
    var ALPHA_LOW = 0.16, ALPHA_HIGH = 0.66;
    var COLOR_EDGE = [104, 84, 184], COLOR_CORE = [214, 186, 250];
    var FADE = 0.4, PUSH = 30;
    var FPS_IDLE = 14, FPS_BUSY = 7, FPS_MIN = 5;
    var CLUSTERS = 3, BALLS = CLUSTERS * 2;
    var DRIFT_FX = [0.07, 0.055, 0.09], DRIFT_FY = [0.06, 0.085, 0.05];
    var DRIFT_PX = [0, 2.2, 4.3], DRIFT_PY = [1, 3.1, 5.2];
    var SPIN = [0.11, -0.08, 0.14], SPIN_P = [0.5, 2.4, 4.1], SEP_P = [0, 2.1, 4.2];
    var SIZE = [1, 0.85, 1.1, 0.9, 0.95, 1.05];

    var ballX = new Float32Array(BALLS), ballY = new Float32Array(BALLS);
    var ballCos = new Float32Array(BALLS), ballSin = new Float32Array(BALLS);
    var ballInvU = new Float32Array(BALLS), ballInvW = new Float32Array(BALLS);
    var width = 0, height = 0, ratio = 1, cols = 0, rows = 0, cellW = 0, cellH = 0, sigma = 60;
    var cellX = null, cellY = null, hidden = null, atlas = null;
    var trail = !reducedMotion;
    var pointerX = 0, pointerY = 0, pushX = 0, pushY = 0, pushTarget = 0, pushLevel = 0, pushRadius = 120;
    var interval = 1000 / FPS_IDLE, cost = 0, slowFrames = 0, clock = 0;
    var fluidMode = finePointer.matches;
    var SIM = 12, FLUID_FPS = 40, FLUID_IDLE = 8, FLUID_FLOOR = 0.1, FLUID_STEP = 0.09, PRESSURE_PASSES = 14;
    var STIR_RADIUS = 34, STIR_GRIP = 0.5, VEL_CAP = 60, VEL_DECAY = 1.7, DYE_RELAX = 0.75, SPEED_SCALE = 30, DYE_GAIN = 2.2;
    var gw = 0, gh = 0;
    var fu = null, fv = null, fu0 = null, fv0 = null, fp = null, fdiv = null, fdye = null, fdye0 = null, fdyeRest = null, fval = null;
    var fluidAlive = 0, hasLast = false, lastPX = 0, lastPY = 0, lastPT = 0, pvx = 0, pvy = 0, splash = null, pathQ = [];

    function buildAtlas() {
      atlas = document.createElement('canvas');
      atlas.width = cellW * LEVELS;
      atlas.height = cellH;
      var a = atlas.getContext('2d');
      a.font = (FONT_PX * ratio) + 'px ui-monospace, Menlo, Consolas, "Courier New", monospace';
      a.textAlign = 'center';
      a.textBaseline = 'middle';
      for (var g = 0; g < LEVELS; g++) {
        var mix = g / (LEVELS - 1);
        var red = Math.round(COLOR_EDGE[0] + (COLOR_CORE[0] - COLOR_EDGE[0]) * mix);
        var green = Math.round(COLOR_EDGE[1] + (COLOR_CORE[1] - COLOR_EDGE[1]) * mix);
        var blue = Math.round(COLOR_EDGE[2] + (COLOR_CORE[2] - COLOR_EDGE[2]) * mix);
        var alpha = ALPHA_LOW + (ALPHA_HIGH - ALPHA_LOW) * mix;
        a.fillStyle = 'rgba(' + red + ',' + green + ',' + blue + ',' + alpha + ')';
        a.fillText(RAMP[g], g * cellW + cellW / 2, cellH / 2 + ratio);
      }
    }

    function layout() {
      width = canvas.clientWidth || window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      ratio = (window.devicePixelRatio || 1) >= 1.5 ? 2 : 1;
      cellW = CELL_W * ratio;
      cellH = CELL_H * ratio;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      cols = Math.ceil(width / CELL_W);
      rows = Math.ceil(height / CELL_H);
      var c, r;
      cellX = new Float32Array(cols);
      cellY = new Float32Array(rows);
      for (c = 0; c < cols; c++) cellX[c] = c * CELL_W + CELL_W / 2;
      for (r = 0; r < rows; r++) cellY[r] = r * CELL_H + CELL_H / 2;

      if (fluidMode) {
        gw = Math.ceil(width / SIM) + 2;
        gh = Math.ceil(height / SIM) + 2;
        var cells = gw * gh;
        fu = new Float32Array(cells); fv = new Float32Array(cells); fu0 = new Float32Array(cells); fv0 = new Float32Array(cells);
        fp = new Float32Array(cells); fdiv = new Float32Array(cells); fval = new Float32Array(cells);
        fdye = new Float32Array(cells); fdye0 = new Float32Array(cells); fdyeRest = new Float32Array(cells);
        for (r = 0; r < gh; r++) {
          for (c = 0; c < gw; c++) {
            var rest = 0.5 + 0.5 * Math.sin(c * 0.34 + 1.6 * Math.sin(r * 0.21 + c * 0.05));
            fdyeRest[r * gw + c] = rest;
            fdye[r * gw + c] = rest;
          }
        }
        fluidAlive = 0;
      }

      hidden = new Uint8Array(cols * rows);
      var card = document.querySelector('.card');
      if (card) {
        var box = card.getBoundingClientRect();
        var left = box.left - 12, right = box.right + 2, top = box.top - 2, bottom = box.bottom + 12;
        for (r = 0; r < rows; r++) {
          for (c = 0; c < cols; c++) {
            if (c * CELL_W >= left && (c + 1) * CELL_W <= right && r * CELL_H >= top && (r + 1) * CELL_H <= bottom) {
              hidden[r * cols + c] = 1;
            }
          }
        }
      }

      var base = (width + height) / 2;
      sigma = base * 0.085;
      pushRadius = Math.max(110, base * 0.16);
      buildAtlas();
    }

    function advect(dst, src, dt) {
      var maxX = gw - 1.001, maxY = gh - 1.001;
      for (var j = 1; j < gh - 1; j++) {
        for (var i = 1; i < gw - 1; i++) {
          var idx = j * gw + i;
          var x = i - fu[idx] * dt, y = j - fv[idx] * dt;
          if (x < 0.5) x = 0.5; else if (x > maxX) x = maxX;
          if (y < 0.5) y = 0.5; else if (y > maxY) y = maxY;
          var i0 = x | 0, j0 = y | 0, sx = x - i0, sy = y - j0;
          var a = j0 * gw + i0, b = a + gw;
          dst[idx] = (1 - sy) * ((1 - sx) * src[a] + sx * src[a + 1]) + sy * ((1 - sx) * src[b] + sx * src[b + 1]);
        }
      }
    }

    function project() {
      var i, j, idx, pass;
      for (j = 1; j < gh - 1; j++) {
        for (i = 1; i < gw - 1; i++) {
          idx = j * gw + i;
          fdiv[idx] = -0.5 * (fu[idx + 1] - fu[idx - 1] + fv[idx + gw] - fv[idx - gw]);
          fp[idx] = 0;
        }
      }
      for (pass = 0; pass < PRESSURE_PASSES; pass++) {
        for (j = 1; j < gh - 1; j++) {
          for (i = 1; i < gw - 1; i++) {
            idx = j * gw + i;
            fp[idx] = (fdiv[idx] + fp[idx - 1] + fp[idx + 1] + fp[idx - gw] + fp[idx + gw]) * 0.25;
          }
        }
      }
      for (j = 1; j < gh - 1; j++) {
        for (i = 1; i < gw - 1; i++) {
          idx = j * gw + i;
          fu[idx] -= 0.5 * (fp[idx + 1] - fp[idx - 1]);
          fv[idx] -= 0.5 * (fp[idx + gw] - fp[idx - gw]);
        }
      }
    }

    function stir(x, y, vx, vy, radius, grip) {
      var cx = x / SIM, cy = y / SIM, rc = radius / SIM;
      var i0 = Math.max(1, Math.floor(cx - rc)), i1 = Math.min(gw - 2, Math.ceil(cx + rc));
      var j0 = Math.max(1, Math.floor(cy - rc)), j1 = Math.min(gh - 2, Math.ceil(cy + rc));
      for (var j = j0; j <= j1; j++) {
        for (var i = i0; i <= i1; i++) {
          var dx = i - cx, dy = j - cy, d = Math.sqrt(dx * dx + dy * dy);
          if (d >= rc) continue;
          var w = 1 - d / rc;
          w = w * w * (3 - 2 * w) * grip;
          var idx = j * gw + i;
          fu[idx] += (vx - fu[idx]) * w;
          fv[idx] += (vy - fv[idx]) * w;
        }
      }
    }

    function sampleVal(x, y) {
      var fx = x / SIM, fy = y / SIM;
      var i0 = fx | 0, j0 = fy | 0, sx = fx - i0, sy = fy - j0;
      if (i0 < 0 || j0 < 0 || i0 >= gw - 1 || j0 >= gh - 1) return 0;
      var a = j0 * gw + i0, b = a + gw;
      return (1 - sy) * ((1 - sx) * fval[a] + sx * fval[a + 1]) + sy * ((1 - sx) * fval[b] + sx * fval[b + 1]);
    }

    function drawFluid(t, dt) {
      var i, j, idx, k;
      var q = pathQ;
      pathQ = [];
      if (!pushTarget) { hasLast = false; pvx = 0; pvy = 0; }
      for (k = 0; k < q.length; k += 3) {
        var px = q[k], py = q[k + 1], pt = q[k + 2];
        if (!hasLast) { lastPX = px; lastPY = py; lastPT = pt; hasLast = true; continue; }
        var mx = px - lastPX, my = py - lastPY, dist = Math.sqrt(mx * mx + my * my);
        if (dist < 0.5) continue;
        var sec = Math.max(0.004, (pt - lastPT) / 1000);
        var ivx = Math.max(-VEL_CAP, Math.min(VEL_CAP, mx / sec / SIM)), ivy = Math.max(-VEL_CAP, Math.min(VEL_CAP, my / sec / SIM));
        pvx += (ivx - pvx) * 0.45; pvy += (ivy - pvy) * 0.45;
        var steps = Math.max(1, Math.ceil(dist / 5));
        for (var m = 1; m <= steps; m++) stir(lastPX + mx * m / steps, lastPY + my * m / steps, pvx, pvy, STIR_RADIUS, STIR_GRIP / Math.sqrt(steps) );
        lastPX = px; lastPY = py; lastPT = pt;
        fluidAlive = 6;
      }
      if (splash) {
        for (var a = 0; a < 16; a++) {
          var ang = a / 16 * 6.283, cs = Math.cos(ang), sn = Math.sin(ang);
          stir(splash.x + cs * 22, splash.y + sn * 22, cs * 32, sn * 32, 40, 0.8);
        }
        splash = null;
        fluidAlive = 6;
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (fluidAlive <= 0) return false;

      var n = gw * gh, tmp, idx2;
      var vdamp = Math.exp(-VEL_DECAY * dt), relax = 1 - Math.exp(-DYE_RELAX * dt);
      advect(fu0, fu, dt); advect(fv0, fv, dt);
      tmp = fu; fu = fu0; fu0 = tmp; tmp = fv; fv = fv0; fv0 = tmp;
      for (idx2 = 0; idx2 < n; idx2++) { fu[idx2] *= vdamp; fv[idx2] *= vdamp; }
      project();
      advect(fdye0, fdye, dt);
      tmp = fdye; fdye = fdye0; fdye0 = tmp;

      var peak = 0;
      for (idx2 = 0; idx2 < n; idx2++) {
        var dy = fdye[idx2] + (fdyeRest[idx2] - fdye[idx2]) * relax;
        fdye[idx2] = dy;
        var sp = Math.sqrt(fu[idx2] * fu[idx2] + fv[idx2] * fv[idx2]);
        var dev = Math.abs(dy - fdyeRest[idx2]);
        var val = sp / SPEED_SCALE + DYE_GAIN * dev * dev;
        fval[idx2] = val;
        if (val > peak) peak = val;
      }

      for (j = 0; j < rows; j++) {
        var row = j * cols, wy = cellY[j];
        for (i = 0; i < cols; i++) {
          idx = row + i;
          if (hidden[idx]) continue;
          var v = sampleVal(cellX[i], wy);
          if (v < FLUID_FLOOR) continue;
          var level = Math.min(LEVELS - 1, ((v - FLUID_FLOOR) / FLUID_STEP) | 0);
          ctx.drawImage(atlas, level * cellW, 0, cellW, cellH, i * cellW, j * cellH, cellW, cellH);
        }
      }
      if (peak < FLUID_FLOOR * 0.7 && !pushTarget) {
        fluidAlive--;
        if (fluidAlive <= 0) { fu.fill(0); fv.fill(0); fdye.set(fdyeRest); }
      } else if (fluidAlive < 3) {
        fluidAlive = 3;
      }
      return true;
    }

    function draw(t) {
      if (fluidMode) { drawFluid(t, 1 / FLUID_FPS); return; }
      var k, r, c, cl;
      for (cl = 0; cl < CLUSTERS; cl++) {
        var cx = width * (0.5 + 0.46 * Math.sin(t * DRIFT_FX[cl] + DRIFT_PX[cl]));
        var cy = height * (0.5 + 0.46 * Math.cos(t * DRIFT_FY[cl] + DRIFT_PY[cl]));
        var angle = t * SPIN[cl] + SPIN_P[cl];
        var axisX = Math.cos(angle), axisY = Math.sin(angle);
        var half = sigma * (0.95 + 0.9 * Math.sin(t * 0.3 + SEP_P[cl]));
        for (var j = 0; j < 2; j++) {
          k = cl * 2 + j;
          var side = j ? 1 : -1;
          var breathe = 1 + 0.12 * Math.sin(t * 0.9 + k * 1.7);
          var along = sigma * SIZE[k] * breathe * 1.25;
          var across = sigma * SIZE[k] * breathe * 0.9;
          ballX[k] = cx + side * axisX * half;
          ballY[k] = cy + side * axisY * half;
          ballCos[k] = axisX;
          ballSin[k] = axisY;
          ballInvU[k] = 1 / (2 * along * along);
          ballInvW[k] = 1 / (2 * across * across);
        }
      }

      if (trail) {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0,0,0,' + FADE + ')';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = 'source-over';
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      pushLevel += (pushTarget - pushLevel) * 0.3;
      pushX += (pointerX - pushX) * 0.4;
      pushY += (pointerY - pushY) * 0.4;
      var pushing = pushLevel > 0.02;
      var pushRadius2 = pushRadius * pushRadius;
      var span = (CEILING - THRESHOLD) / LEVELS;

      for (r = 0; r < rows; r++) {
        var y = cellY[r], row = r * cols;
        for (c = 0; c < cols; c++) {
          if (hidden[row + c]) continue;
          var x = cellX[c], yy = y;
          if (pushing) {
            var px = x - pushX, py = y - pushY, pd2 = px * px + py * py;
            if (pd2 < pushRadius2) {
              var pd = Math.sqrt(pd2) || 1, pw = 1 - pd / pushRadius;
              var amount = pw * pw * PUSH * pushLevel;
              x -= px / pd * amount;
              yy -= py / pd * amount;
            }
          }
          var total = 0;
          for (k = 0; k < BALLS; k++) {
            var dx = x - ballX[k], dy = yy - ballY[k];
            var u = dx * ballCos[k] + dy * ballSin[k];
            var w = dy * ballCos[k] - dx * ballSin[k];
            var q = u * u * ballInvU[k] + w * w * ballInvW[k];
            if (q < 9) total += Math.exp(-q);
          }
          if (total < THRESHOLD) continue;
          var level = Math.min(LEVELS - 1, ((total - THRESHOLD) / span) | 0);
          if (trail) ctx.clearRect(c * cellW, r * cellH, cellW, cellH);
          ctx.drawImage(atlas, level * cellW, 0, cellW, cellH, c * cellW, r * cellH, cellW, cellH);
        }
      }
    }

    var lastNow = 0;
    function frame(now) {
      var started = performance.now();
      clock = now / 1000 + 6;
      if (fluidMode) {
        var fdt = lastNow ? Math.min((now - lastNow) / 1000, 0.05) : 1 / FLUID_FPS;
        lastNow = now;
        var live = drawFluid(clock, fdt);
        var took = performance.now() - started;
        cost += (took - cost) * 0.15;
        var gap = live ? (engine.busy() ? 1000 / 20 : 1000 / FLUID_FPS) : 1000 / FLUID_IDLE;
        if (live && performance.now() > adaptAfter && cost > 6) gap = Math.min(1000 / 15, gap * 1.4);
        setTimeout(function () { requestAnimationFrame(frame); }, Math.max(0, gap - took));
        return;
      }
      draw(clock);
      var spent = performance.now() - started;
      cost += (spent - cost) * 0.15;
      if (performance.now() > adaptAfter && cost > 3.5 && interval < 1000 / FPS_MIN) {
        slowFrames++;
        if (slowFrames > 12) { interval = Math.min(1000 / FPS_MIN, interval * 1.3); slowFrames = 0; }
      } else {
        slowFrames = 0;
      }
      var wait = engine.busy() ? Math.max(interval, 1000 / FPS_BUSY) : interval;
      setTimeout(function () { requestAnimationFrame(frame); }, Math.max(0, wait - spent));
    }

    if (!reducedMotion && finePointer.matches) {
      window.addEventListener('pointermove', function (e) {
        if (e.pointerType === 'touch') return;
        pointerX = e.clientX;
        pointerY = e.clientY;
        if (!pushTarget) { pushX = pointerX; pushY = pointerY; }
        pushTarget = 1;
        if (fluidMode) {
          var list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
          if (!list || !list.length) list = [e];
          for (var li = 0; li < list.length; li++) pathQ.push(list[li].clientX, list[li].clientY, list[li].timeStamp || performance.now());
          if (pathQ.length > 600) pathQ.splice(0, pathQ.length - 600);
        }
      }, { passive: true });
      document.documentElement.addEventListener('pointerleave', function () { pushTarget = 0; });
      window.addEventListener('blur', function () { pushTarget = 0; });
      if (fluidMode) {
        window.addEventListener('pointerdown', function (e) {
          if (e.pointerType === 'touch') return;
          splash = { x: e.clientX, y: e.clientY };
        }, { passive: true });
      }
    }

    var resizeQueued = 0;
    window.addEventListener('resize', function () {
      if (resizeQueued) return;
      resizeQueued = requestAnimationFrame(function () {
        resizeQueued = 0;
        layout();
        if (reducedMotion) draw(clock);
      });
    });

    function start() {
      layout();
      clock = 6;
      draw(clock);
      canvas.classList.add('on');
      if (!reducedMotion) setTimeout(function () { requestAnimationFrame(frame); }, interval);
    }

    if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
  }

  function initSnow() {
    var canvas = document.getElementById('snow');
    var ctx = canvas && canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;
    if (reducedMotion) { canvas.style.display = 'none'; return; }

    var FPS_IDLE = 30, MAX_FLAKES = 120, MIN_FLAKES = 40, AREA_PER_FLAKE = 9000;
    var MAX_DEBRIS = 160, COL_W = 3, PILE_CAP = 15, PILE_START = 1.6, REPOSE = 0.85;
    var FLAKE_AREA = 2, DEBRIS_AREA = 14, LAND_UP = 0.3, STAY_UP = 0.4, SLIDE_TG = 0.5, OFFSCREEN = 100;
    var width = 0, height = 0, ratio = 1, total = 0, active = 0;
    var flakes = [], debris = [], sprite = null, last = 0, cost = 0, slowFrames = 0;
    var cardEl = document.querySelector('.card');
    var card = { left: 0, right: 0, top: 0, bottom: 0 }, cardCheck = 0, removed = 0;
    var edges = [];
    for (var ei = 0; ei < 4; ei++) edges.push({ ox: 0, oy: 0, tx: 1, ty: 0, nx: 0, ny: -1, len: 0, cols: 0, pile: new Float32Array(0), max: 0, up: 0, tg: 0, spill: 0, seed: ei === 0 });
    var pointer = { x: 0, y: 0, px: 0, py: 0, has: false, down: false, moved: false, touch: false };
    var seg = { on: false, x0: 0, y0: 0, x1: 0, y1: 0, vx: 0, vy: 0, speed: 0, radius: 44 };
    var grav = { x: 0, y: 1, tx: 0, ty: 1, mag: 1, tmag: 1, live: false };

    function buildSprite() {
      var size = 48;
      sprite = document.createElement('canvas');
      sprite.width = sprite.height = size;
      var s = sprite.getContext('2d');
      var g = s.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.8, 'rgba(255,255,255,0.25)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      s.fillStyle = g;
      s.fillRect(0, 0, size, size);
    }

    function measureCard() {
      if (!cardEl) return;
      var box = cardEl.getBoundingClientRect();
      card.left = box.left; card.right = box.right; card.top = box.top; card.bottom = box.bottom;
      var w = box.width, h = box.height;
      var defs = [
        [box.left, box.top, 1, 0, 0, -1, w],
        [box.right, box.top, 0, 1, 1, 0, h],
        [box.left, box.bottom, 1, 0, 0, 1, w],
        [box.left, box.top, 0, 1, -1, 0, h]
      ];
      for (var k = 0; k < 4; k++) {
        var e = edges[k], d = defs[k];
        e.ox = d[0]; e.oy = d[1]; e.tx = d[2]; e.ty = d[3]; e.nx = d[4]; e.ny = d[5]; e.len = d[6];
        var cols = Math.max(1, Math.ceil(e.len / COL_W));
        if (cols !== e.cols) {
          var next = new Float32Array(cols);
          for (var i = 0; i < cols; i++) next[i] = e.pile.length ? e.pile[Math.min(e.pile.length - 1, Math.round(i * e.pile.length / cols))] : (e.seed ? PILE_START : 0);
          e.pile = next;
          e.cols = cols;
        }
      }
    }

    function updateEdges() {
      for (var k = 0; k < 4; k++) {
        var e = edges[k];
        e.up = -(e.nx * grav.x + e.ny * grav.y);
        e.tg = e.tx * grav.x + e.ty * grav.y;
      }
    }

    function insideCard(x, y) {
      return x > card.left && x < card.right && y > card.top && y < card.bottom;
    }

    function spawnUpstream(f) {
      var px = Math.random() * width, py = Math.random() * height;
      var m = f.size * 2 + Math.random() * 16;
      var t = Infinity;
      if (grav.x > 0.001) t = Math.min(t, (px + m) / grav.x);
      else if (grav.x < -0.001) t = Math.min(t, (px - width - m) / grav.x);
      if (grav.y > 0.001) t = Math.min(t, (py + m) / grav.y);
      else if (grav.y < -0.001) t = Math.min(t, (py - height - m) / grav.y);
      f.x = px - grav.x * t;
      f.y = py - grav.y * t;
    }

    function resetFlake(f, initial) {
      var depth = Math.random();
      f.depth = depth;
      f.size = 2.2 + depth * depth * 6.5;
      f.speed = 16 + depth * 40;
      f.alpha = 0.3 + depth * 0.55;
      f.sway = 6 + depth * 18;
      f.swayRate = 0.35 + Math.random() * 0.7;
      f.phase = Math.random() * 6.283;
      if (initial) {
        var tries = 0;
        do {
          f.x = Math.random() * width; f.y = Math.random() * height; tries++;
        } while (tries < 8 && f.x > card.left - PILE_CAP - 4 && f.x < card.right + PILE_CAP + 4 && f.y > card.top - PILE_CAP - 4 && f.y < card.bottom + PILE_CAP + 4);
        if (tries >= 8) spawnUpstream(f);
      } else {
        spawnUpstream(f);
      }
      var sp = f.speed * (0.25 + 0.75 * grav.mag);
      f.vx = grav.x * sp;
      f.vy = grav.y * sp;
      return f;
    }

    function addSnow(e, s, area) {
      var P = e.pile, cols = e.cols;
      var center = s / COL_W;
      var sigma = Math.max(1.2, Math.sqrt(area / FLAKE_AREA) / COL_W * 1.1);
      var lo = Math.max(0, Math.floor(center - sigma * 3)), hi = Math.min(cols - 1, Math.ceil(center + sigma * 3));
      var sum = 0, j, w;
      for (j = lo; j <= hi; j++) sum += Math.exp(-((j - center) * (j - center)) / (2 * sigma * sigma));
      if (!sum) return;
      for (j = lo; j <= hi; j++) {
        w = Math.exp(-((j - center) * (j - center)) / (2 * sigma * sigma)) / sum;
        var room = Math.max(0, 1 - P[j] / PILE_CAP);
        P[j] = Math.min(PILE_CAP, P[j] + area * w / COL_W * room);
      }
    }

    function spawnDebris(x, y, vx, vy) {
      var d;
      if (debris.length < MAX_DEBRIS) { d = {}; debris.push(d); }
      else {
        for (var i = 0; i < debris.length; i++) if (!debris[i].live) { d = debris[i]; break; }
        if (!d) return false;
      }
      d.live = true;
      d.size = 2.2 + Math.random() * 1.4;
      d.alpha = 0.75 + Math.random() * 0.2;
      d.speed = 20 + Math.random() * 14;
      d.sway = 6 + Math.random() * 8;
      d.swayRate = 0.5 + Math.random() * 0.6;
      d.phase = Math.random() * 6.283;
      d.x = x; d.y = y; d.vx = vx; d.vy = vy;
      return true;
    }

    function shed(e, col, amount) {
      removed += amount * COL_W;
      while (removed >= DEBRIS_AREA) {
        removed -= DEBRIS_AREA;
        var s = (col + Math.random()) * COL_W, h = e.pile[col];
        var fall = 40 + Math.random() * 40;
        if (!spawnDebris(e.ox + e.tx * s + e.nx * h, e.oy + e.ty * s + e.ny * h, grav.x * fall + e.tx * (Math.random() - 0.5) * 40, grav.y * fall + e.ty * (Math.random() - 0.5) * 40)) { removed = 0; break; }
      }
    }

    function settle(dt) {
      for (var k = 0; k < 4; k++) {
        var e = edges[k], P = e.pile, n = e.cols, i, d, m, take;
        var max = 0;
        for (i = 0; i < n; i++) if (P[i] > max) max = P[i];
        if (max <= 0.001) { e.max = 0; continue; }

        if (e.up < STAY_UP) {
          var frac = Math.min(0.6, Math.max(0, (STAY_UP - e.up) / (STAY_UP + 0.3)) * 2.4 * dt + 0.004);
          for (i = 0; i < n; i++) {
            if (P[i] <= 0) continue;
            take = P[i] * frac;
            if (P[i] < 0.05) take = P[i];
            P[i] -= take;
            shed(e, i, take);
          }
        } else if (Math.abs(e.tg) > SLIDE_TG) {
          var dir = e.tg > 0 ? 1 : -1;
          var move = Math.min(0.5, (Math.abs(e.tg) - SLIDE_TG) * 5 * dt);
          var from = dir > 0 ? n - 1 : 0, to = dir > 0 ? -1 : n;
          for (i = from; i !== to; i -= dir) {
            take = P[i] * move;
            if (take <= 0) continue;
            P[i] -= take;
            var nxt = i + dir;
            if (nxt < 0 || nxt >= n) shed(e, i, take);
            else P[nxt] = Math.min(PILE_CAP, P[nxt] + take);
          }
        }

        for (var pass = 0; pass < 2; pass++) {
          for (i = 0; i < n - 1; i++) {
            d = P[i] - P[i + 1];
            if (d > REPOSE) { m = (d - REPOSE) * 0.3; P[i] -= m; P[i + 1] += m; }
            else if (d < -REPOSE) { m = (-d - REPOSE) * 0.3; P[i] += m; P[i + 1] -= m; }
          }
          if (P[0] > REPOSE) P[0] -= (P[0] - REPOSE) * 0.3;
          if (P[n - 1] > REPOSE) P[n - 1] -= (P[n - 1] - REPOSE) * 0.3;
        }
        max = 0;
        for (i = 0; i < n; i++) if (P[i] > max) max = P[i];
        e.max = max;
      }
    }

    function pushFlake(f) {
      var dx = seg.x1 - seg.x0, dy = seg.y1 - seg.y0, len2 = dx * dx + dy * dy;
      var t = len2 ? ((f.x - seg.x0) * dx + (f.y - seg.y0) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      var nx = f.x - (seg.x0 + dx * t), ny = f.y - (seg.y0 + dy * t);
      var dist = Math.sqrt(nx * nx + ny * ny);
      if (dist >= seg.radius) return;
      var w = 1 - dist / seg.radius;
      w *= w;
      var norm = dist || 1;
      var kick = Math.min(seg.speed, 900) * 0.3;
      f.vx += seg.vx * w * 0.7 + nx / norm * kick * w;
      f.vy += seg.vy * w * 0.7 + ny / norm * kick * w;
      var v2 = f.vx * f.vx + f.vy * f.vy;
      if (v2 > 640000) { var scale = 800 / Math.sqrt(v2); f.vx *= scale; f.vy *= scale; }
    }

    function carve() {
      if (!seg.on) return;
      var steps = Math.max(1, Math.min(8, Math.ceil(Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) / (seg.radius * 0.5))));
      var rate = 0.7 + seg.speed * 0.004;
      var spread = Math.min(seg.speed, 900);
      for (var k = 0; k <= steps; k++) {
        var sx = seg.x0 + (seg.x1 - seg.x0) * k / steps, sy = seg.y0 + (seg.y1 - seg.y0) * k / steps;
        for (var ei2 = 0; ei2 < 4; ei2++) {
          var e = edges[ei2];
          if (e.max <= 0.05) continue;
          var rx = sx - e.ox, ry = sy - e.oy;
          var ls = rx * e.tx + ry * e.ty, ld = rx * e.nx + ry * e.ny;
          if (ls < -seg.radius || ls > e.len + seg.radius || ld > PILE_CAP + seg.radius || ld < -seg.radius) continue;
          var lo = Math.max(0, Math.floor((ls - seg.radius) / COL_W)), hi = Math.min(e.cols - 1, Math.ceil((ls + seg.radius) / COL_W));
          for (var c = lo; c <= hi; c++) {
            var cs = (c + 0.5) * COL_W, h = e.pile[c];
            if (h <= 0.05) continue;
            var cdx = cs - ls, cdy = h - ld;
            var w = 1 - Math.sqrt(cdx * cdx + cdy * cdy) / seg.radius;
            if (w <= 0) continue;
            var take = Math.min(h, w * rate);
            e.pile[c] -= take;
            removed += take * COL_W;
            while (removed >= DEBRIS_AREA) {
              removed -= DEBRIS_AREA;
              var kickOut = 40 + Math.random() * (90 + spread * 0.15);
              var ok = spawnDebris(e.ox + e.tx * (c + Math.random()) * COL_W + e.nx * e.pile[c], e.oy + e.ty * (c + Math.random()) * COL_W + e.ny * e.pile[c],
                seg.vx * 0.55 + (Math.random() - 0.5) * (60 + spread * 0.2) + e.nx * kickOut,
                seg.vy * 0.45 + e.ny * kickOut);
              if (!ok) { removed = 0; break; }
            }
          }
        }
      }
    }

    function absorb(f, area) {
      for (var k = 0; k < 4; k++) {
        var e = edges[k];
        if (e.up < LAND_UP) continue;
        var rx = f.x - e.ox, ry = f.y - e.oy;
        var s = rx * e.tx + ry * e.ty, d = rx * e.nx + ry * e.ny;
        if (s < 0 || s >= e.len || d < -40 || d > PILE_CAP + f.size) continue;
        var col = Math.min(e.cols - 1, (s / COL_W) | 0);
        if (d - f.size * 0.25 <= e.pile[col]) { addSnow(e, s, area); return true; }
      }
      return false;
    }

    function stepFlake(f, dt, isDebris) {
      var k = 1 - Math.exp(-(isDebris ? 1.4 : 1.6) * dt);
      f.phase += f.swayRate * dt;
      var sp = f.speed * (0.25 + 0.75 * grav.mag);
      var sway = Math.cos(f.phase) * f.sway * f.swayRate;
      f.vx += (grav.x * sp - grav.y * sway - f.vx) * k;
      f.vy += (grav.y * sp + grav.x * sway - f.vy) * k;
      if (seg.on) pushFlake(f);
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      if (absorb(f, isDebris ? DEBRIS_AREA : f.size * f.size * FLAKE_AREA)) return true;
      if (insideCard(f.x, f.y)) return true;
      return f.x < -OFFSCREEN || f.x > width + OFFSCREEN || f.y < -OFFSCREEN || f.y > height + OFFSCREEN;
    }

    function drawPiles() {
      for (var k = 0; k < 4; k++) {
        var e = edges[k];
        if (e.max < 0.2) continue;
        var g = ctx.createLinearGradient(e.ox + e.nx * PILE_CAP, e.oy + e.ny * PILE_CAP, e.ox - e.nx * 2, e.oy - e.ny * 2);
        g.addColorStop(0, 'rgba(255,255,255,0.98)');
        g.addColorStop(1, 'rgba(208,218,250,0.92)');
        ctx.beginPath();
        ctx.moveTo(e.ox - e.nx * 2, e.oy - e.ny * 2);
        for (var i = 0; i < e.cols; i++) {
          var s = i * COL_W + COL_W / 2, h = e.pile[i];
          ctx.lineTo(e.ox + e.tx * s + e.nx * h, e.oy + e.ty * s + e.ny * h);
        }
        ctx.lineTo(e.ox + e.tx * e.len - e.nx * 2, e.oy + e.ty * e.len - e.ny * 2);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
      }
    }

    function stepGravity(dt) {
      var k = 1 - Math.exp(-5 * dt);
      var nx = grav.x + (grav.tx - grav.x) * k, ny = grav.y + (grav.ty - grav.y) * k;
      var len = Math.sqrt(nx * nx + ny * ny);
      if (len < 0.05) { nx = grav.tx; ny = grav.ty; len = 1; }
      grav.x = nx / len; grav.y = ny / len;
      grav.mag += (grav.tmag - grav.mag) * k;
      grav.live = Math.abs(grav.tx - grav.x) + Math.abs(grav.ty - grav.y) + Math.abs(grav.tmag - grav.mag) > 0.01;
      updateEdges();
    }

    function layout() {
      width = window.innerWidth;
      height = window.innerHeight;
      ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      total = Math.max(MIN_FLAKES, Math.min(MAX_FLAKES, Math.round(width * height / AREA_PER_FLAKE)));
      if (active === 0 || active > total) active = total;
      measureCard();
      updateEdges();
      while (flakes.length < MAX_FLAKES) flakes.push(resetFlake({}, true));
    }

    function frame(now) {
      var started = performance.now();
      var dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / FPS_IDLE;
      last = now;

      if (now - cardCheck > 1000) { cardCheck = now; measureCard(); }
      stepGravity(dt);

      seg.on = false;
      if (pointer.has && pointer.moved && dt > 0) {
        var mx = pointer.x - pointer.px, my = pointer.y - pointer.py, len = Math.sqrt(mx * mx + my * my);
        if (len > 0.5) {
          seg.on = true;
          seg.x0 = pointer.px; seg.y0 = pointer.py; seg.x1 = pointer.x; seg.y1 = pointer.y;
          seg.vx = Math.max(-1500, Math.min(1500, mx / dt));
          seg.vy = Math.max(-1500, Math.min(1500, my / dt));
          seg.speed = len / dt;
          seg.radius = pointer.touch ? 64 : 44;
        }
        pointer.px = pointer.x; pointer.py = pointer.y; pointer.moved = false;
      }

      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);

      carve();
      settle(dt);
      drawPiles();

      var i, f;
      for (i = 0; i < active; i++) {
        f = flakes[i];
        if (stepFlake(f, dt, false)) resetFlake(f, false);
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(sprite, f.x - f.size, f.y - f.size, f.size * 2, f.size * 2);
      }
      var liveDebris = 0;
      for (i = 0; i < debris.length; i++) {
        f = debris[i];
        if (!f.live) continue;
        if (stepFlake(f, dt, true)) { f.live = false; continue; }
        liveDebris++;
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(sprite, f.x - f.size, f.y - f.size, f.size * 2, f.size * 2);
      }
      ctx.globalAlpha = 1;

      var spent = performance.now() - started;
      cost += (spent - cost) * 0.1;
      if (performance.now() > adaptAfter && cost > 3 && active > MIN_FLAKES * 0.6) {
        slowFrames++;
        if (slowFrames > 20) { active = Math.max(Math.round(MIN_FLAKES * 0.6), Math.round(active * 0.85)); slowFrames = 0; }
      } else {
        slowFrames = 0;
      }
      var lively = seg.on || liveDebris > 0 || pointer.moved || grav.live;
      if (lively) requestAnimationFrame(frame);
      else setTimeout(function () { requestAnimationFrame(frame); }, Math.max(0, 1000 / FPS_IDLE - spent));
    }

    function screenAngle() {
      var a = 0;
      if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number') a = window.screen.orientation.angle;
      else if (typeof window.orientation === 'number') a = window.orientation;
      return a * Math.PI / 180;
    }

    function onTilt(e) {
      if (e.beta === null || e.gamma === null || e.beta === undefined || e.gamma === undefined) return;
      var b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
      var dx = Math.sin(g) * Math.cos(b), dy = Math.sin(b);
      var a = screenAngle(), ca = Math.cos(a), sa = Math.sin(a);
      var gx = dx * ca + dy * sa, gy = -dx * sa + dy * ca;
      var mag = Math.sqrt(gx * gx + gy * gy);
      if (mag > 0.12) { grav.tx = gx / mag; grav.ty = gy / mag; }
      grav.tmag = Math.min(1, Math.max(0.2, mag / 0.5));
      grav.live = true;
    }

    function initTilt() {
      var DO = window.DeviceOrientationEvent;
      if (!DO) return;
      window.addEventListener('deviceorientation', onTilt, true);
      if (typeof DO.requestPermission !== 'function') return;
      var asking = false;
      function done() {
        window.removeEventListener('touchend', ask);
        window.removeEventListener('click', ask);
      }
      function ask() {
        if (asking) return;
        var req;
        try { req = DO.requestPermission(); } catch (err) { return; }
        if (!req || !req.then) return;
        asking = true;
        req.then(function (state) {
          asking = false;
          if (state === 'granted' || state === 'denied') done();
        }).catch(function () { asking = false; });
      }
      window.addEventListener('touchend', ask, { passive: true });
      window.addEventListener('click', ask, { passive: true });
    }

    window.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' && !pointer.down) return;
      if (!pointer.has) { pointer.px = e.clientX; pointer.py = e.clientY; }
      pointer.x = e.clientX; pointer.y = e.clientY;
      pointer.has = true; pointer.moved = true; pointer.touch = e.pointerType !== 'mouse';
    }, { passive: true });
    window.addEventListener('pointerdown', function (e) {
      pointer.down = true;
      pointer.x = pointer.px = e.clientX; pointer.y = pointer.py = e.clientY;
      pointer.has = true; pointer.moved = false; pointer.touch = e.pointerType !== 'mouse';
    }, { passive: true });
    function pointerEnd(e) {
      pointer.down = false;
      if (e.pointerType !== 'mouse') pointer.has = false;
    }
    window.addEventListener('pointerup', pointerEnd, { passive: true });
    window.addEventListener('pointercancel', pointerEnd, { passive: true });
    document.documentElement.addEventListener('pointerleave', function () { pointer.has = false; });
    window.addEventListener('blur', function () { pointer.has = false; pointer.down = false; });

    var resizeQueued = 0;
    window.addEventListener('resize', function () {
      if (resizeQueued) return;
      resizeQueued = requestAnimationFrame(function () { resizeQueued = 0; layout(); });
    });

    function start() {
      buildSprite();
      layout();
      initTilt();
      requestAnimationFrame(frame);
    }
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
  }

  var fieldsById = {};
  var fieldEls = document.querySelectorAll('.goo-field');
  for (var f = 0; f < fieldEls.length; f++) fieldsById[fieldEls[f].id] = createField(fieldEls[f]);
  var buttons = document.querySelectorAll('.btn');
  for (var b = 0; b < buttons.length; b++) createButton(buttons[b]);
  initLoader();
  initMenu();
  initAscii();
  initSnow();
  loadCursor();
})();
