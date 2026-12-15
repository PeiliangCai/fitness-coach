(() => {
  const sourceSize = [1920, 835];
  const width = 1536;
  const height = 668;
  const duration = 8;
  const fps = 30;
  const turn = Math.PI * 2;
  const enhanced = { body: 1.8, wind: 1.8 };
  const adopted = { body: 1.5, wind: 2 };
  const app = { body: 3.6, wind: 2.75, breathCycles: 2, moveFist: true };

  const vertexSource = `
    attribute vec2 a_position;
    varying vec2 v_image;

    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      v_image = vec2(a_position.x + 1.0, 1.0 - a_position.y) * 0.5;
    }
  `;

  // Coordinates are measured against the unscaled source image. Inverse
  // sampling moves the existing brushwork across each feathered region once.
  const fragmentSource = `
    precision highp float;
    varying vec2 v_image;
    uniform sampler2D u_art;
    uniform vec2 u_size;
    uniform vec3 u_breath;
    uniform vec3 u_wind;
    uniform vec3 u_drift;
    uniform vec2 u_strength;

    float oval(vec2 p, vec2 center, vec2 radii, float core) {
      return 1.0 - smoothstep(core, 1.0, length((p - center) / radii));
    }

    vec2 breathing(vec2 p) {
      // Trace the upper edge of the near thumb, plus a buffer above it.
      float knuckle = max(p.x - 735.0, 0.0);
      float thumbTop = 531.0 - 0.09 * (p.x - 430.0) - 0.00135 * knuckle * knuckle;
      float aboveThumb = 1.0 - smoothstep(thumbTop - 38.0, thumbTop - 11.0, p.y);
      float beforePalm = 1.0 - smoothstep(951.0, 1006.0, p.x);
      float aroundFace = 1.0 - oval(p, vec2(574.0, 185.0), vec2(164.0, 171.0), 0.86);

      float left = oval(p, vec2(378.0, 268.0), vec2(110.0, 147.0), 0.24);
      float right = oval(p, vec2(837.0, 275.0), vec2(172.0, 119.0), 0.27);
      float chest = oval(p, vec2(645.0, 420.0), vec2(280.0, 144.0), 0.21);
      vec2 upper = (vec2(-4.6, -7.7) * left + vec2(5.4, -9.0) * right
        + vec2(2.8, -7.3) * chest) * aboveThumb * beforePalm * aroundFace;

      // The ribs are behind the hand. Let them expand only below its edge.
      float underThumb = smoothstep(701.0, 754.0, p.y);
      float ribs = oval(p, vec2(665.0, 775.0), vec2(269.0, 134.0), 0.25);
      vec2 lower = vec2((p.x - 646.0) * 0.047, 4.4) * ribs * underThumb;
      return u_breath.x * upper + u_breath.y * lower;
    }

    vec2 hairTips(vec2 p) {
      float left = oval(p, vec2(342.0, 93.0), vec2(116.0, 89.0), 0.2)
        * (1.0 - smoothstep(369.0, 430.0, p.x));
      float right = oval(p, vec2(836.0, 89.0), vec2(142.0, 144.0), 0.23)
        * smoothstep(674.0, 824.0, p.x) * (1.0 - smoothstep(907.0, 946.0, p.x));
      vec2 looseStrands = vec2(u_wind.x * 5.9 + u_wind.y * 1.3, u_wind.x * 7.6 - u_wind.y * 2.9);
      return vec2(looseStrands.x * 0.72, -looseStrands.y * 0.66) * left + looseStrands * right;
    }

    vec2 farArm(vec2 p) {
      // Follow the raised shoulder with the small, closed fist and its sleeve.
      // The leading hand stays anchored in front of both.
      float fist = oval(p, vec2(203.0, 674.0), vec2(137.0, 117.0), 0.54);
      float sleeve = oval(p, vec2(323.0, 706.0), vec2(137.0, 96.0), 0.26)
        * (1.0 - smoothstep(351.0, 396.0, p.x));
      return u_breath.z * (vec2(-4.2, -7.4) * fist + vec2(-2.2, -2.8) * sleeve);
    }

    vec2 paperAndInk(vec2 p) {
      float leftMist = oval(p, vec2(59.0, 270.0), vec2(254.0, 221.0), 0.35);
      float farMist = oval(p, vec2(1867.0, 522.0), vec2(232.0, 154.0), 0.4);
      float upperMist = oval(p, vec2(75.0, 57.0), vec2(251.0, 139.0), 0.4);
      vec2 wash = leftMist * vec2(u_drift.x * 11.0, u_drift.y * 7.0)
        + farMist * vec2(-u_drift.y * 7.0, u_drift.x * 4.5)
        + upperMist * vec2(u_drift.y * 6.0, u_drift.x * 2.4);

      // The large airborne leaf and the left tips of the bamboo are already
      // painted into the source. Deform their immediate surroundings as well.
      float looseLeaf = oval(p, vec2(203.0, 361.0), vec2(118.0, 89.0), 0.44);
      float tips = oval(p, vec2(1685.0, 698.0), vec2(146.0, 133.0), 0.33)
        * (1.0 - smoothstep(1735.0, 1792.0, p.x));
      vec2 leaf = vec2(u_drift.z * 11.0, u_wind.z * 6.0) * looseLeaf;
      vec2 bamboo = vec2(u_wind.x * 4.5, u_wind.z * 6.8) * tips;
      return wash + leaf + bamboo;
    }

    void main() {
      vec2 p = v_image * u_size;
      vec2 padding = min(p, u_size - p);
      float keepEdges = smoothstep(0.0, 23.0, min(padding.x, padding.y));
      vec2 person = (breathing(p) + hairTips(p) + farArm(p)) * u_strength.x;
      vec2 environment = paperAndInk(p) * u_strength.y;
      vec2 offset = (person + environment) * keepEdges;
      gl_FragColor = texture2D(u_art, (p - offset) / u_size);
    }
  `;

  const leafShapes = [
    new Path2D("M -25 0 C -12 -2 -8 -6 1 -7 C 13 -8 18 -4 25 -1 C 15 1 10 7 0 7 C -10 7 -15 3 -25 0 Z"),
    new Path2D("M -25 0 C -13 0 -10 -8 1 -8 C 11 -8 18 -4 25 -2 C 16 0 13 5 2 7 C -8 9 -16 5 -25 0 Z")
  ];
  const leafVein = new Path2D("M -24 0 Q -7 1 8 -1 Q 16 -2 22 -1.7");
  const passingLeaves = [
    { from: [37, 490], travel: [181, -69], phase: 0.10, arc: 16, baseAngle: -0.20, size: 0.78, density: 0.89, blur: 0.25, shape: 0 },
    { from: [1892, 402], travel: [-183, 117], phase: 0.49, arc: 19, baseAngle: 0.68, size: 0.65, density: 0.51, blur: 0.9, shape: 1 },
    { from: [1461, 835], travel: [-194, -63], phase: 0.77, arc: 19, baseAngle: 0.22, size: 1.09, density: 0.72, blur: 0.86, shape: 0 }
  ];

  function ease(start, end, value) {
    const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }

  function drawPassingLeaves(context, fraction, strength) {
    const density = ease(0, 1, strength);
    if (!density) return;

    for (const leaf of passingLeaves) {
      const progress = (fraction + leaf.phase) % 1;
      const angle = progress * turn;
      const visibility = ease(0.02, 0.19, progress) * (1 - ease(0.74, 0.98, progress));
      if (visibility === 0) continue;

      const x = leaf.from[0] + leaf.travel[0] * 0.5
        + strength * (leaf.travel[0] * (progress - 0.5) + 9 * Math.sin(angle));
      const y = leaf.from[1] + leaf.travel[1] * 0.5
        + strength * (leaf.travel[1] * (progress - 0.5) + leaf.arc * Math.sin(angle));
      const flip = 1 + Math.min(1, strength) * (Math.cos(angle * 2 - leaf.phase * turn) - 1);

      context.save();
      context.translate(x, y);
      context.rotate(leaf.baseAngle + strength * (0.31 * Math.sin(angle * 2) + 0.15 * Math.sin(angle)));
      context.scale(leaf.size, leaf.size * flip);
      context.globalAlpha = density * leaf.density * visibility * (0.66 + 0.34 * Math.abs(flip));
      context.filter = `blur(${leaf.blur}px)`;

      const ink = context.createLinearGradient(0, -7, 2, 7);
      ink.addColorStop(0, "#434a3e");
      ink.addColorStop(0.57, "#181d17");
      ink.addColorStop(1, "#35392d");
      context.fillStyle = ink;
      context.fill(leafShapes[leaf.shape]);
      context.strokeStyle = "#72796a";
      context.lineWidth = 0.65;
      context.stroke(leafVein);
      context.restore();
    }
  }

  function makeShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function createInkRenderer(canvas, source, handleContextLoss) {
    const artwork = document.createElement("canvas");
    artwork.width = canvas.width;
    artwork.height = canvas.height;
    const gl = artwork.getContext("webgl", { alpha: false, antialias: false });
    if (!gl) throw new Error("WebGL is required to export the animation.");
    if (handleContextLoss) artwork.addEventListener("webglcontextlost", handleContextLoss);

    const program = gl.createProgram();
    gl.attachShader(program, makeShader(gl, gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, makeShader(gl, gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);

    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    gl.viewport(0, 0, artwork.width, artwork.height);
    gl.uniform2f(gl.getUniformLocation(program, "u_size"), ...sourceSize);
    const breath = gl.getUniformLocation(program, "u_breath");
    const wind = gl.getUniformLocation(program, "u_wind");
    const drift = gl.getUniformLocation(program, "u_drift");
    const strength = gl.getUniformLocation(program, "u_strength");

    const context = canvas.getContext("2d", { alpha: false });

    return (seconds, bodyStrength = 1, windStrength = 1, { breathCycles = 1, moveFist = false } = {}) => {
      if (artwork.width !== canvas.width || artwork.height !== canvas.height) {
        artwork.width = canvas.width;
        artwork.height = canvas.height;
        gl.viewport(0, 0, artwork.width, artwork.height);
      }
      const fraction = (seconds % duration + duration) % duration / duration;
      const phase = fraction * turn;
      const breathPhase = phase * breathCycles;
      const inhale = (1 - Math.cos(breathPhase + 0.23 * Math.sin(breathPhase))) / 2;
      const ribRise = (1 - Math.cos(breathPhase - 0.32)) / 2;
      const followThrough = moveFist ? (1 - Math.cos(breathPhase - 0.48)) / 2 : 0;
      gl.uniform3f(breath, inhale, ribRise, followThrough);
      gl.uniform3f(wind,
        0.65 * Math.sin(2 * phase + 0.4) + 0.35 * Math.sin(3 * phase - 0.45),
        Math.sin(4 * phase + 1.13),
        0.66 * Math.sin(2 * phase - 0.81) + 0.34 * Math.sin(phase + 0.2));
      gl.uniform3f(drift, Math.sin(phase - 0.43), Math.sin(phase + 1.17), Math.sin(phase + 0.37));
      gl.uniform2f(strength, bodyStrength, windStrength);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      context.setTransform(canvas.width / sourceSize[0], 0, 0, canvas.height / sourceSize[1], 0, 0);
      context.drawImage(artwork, 0, 0, ...sourceSize);
      drawPassingLeaves(context, fraction, windStrength);
    };
  }

  window.inkArtwork = { width, height, duration, fps, enhanced, adopted, app, createInkRenderer };
})();
