// Rasterizer calibration microbenchmark (shared by the harness and the real-device bench page).
// Measures fragment ALU throughput (GFLOPS) and fill rate on a private WebGL2 context.
export function calibrate(w, h, { K = 512, reps = 3 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
  const vs = `#version 300 es
  in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
  const fs = (k) => `#version 300 es
  precision highp float; out vec4 o; uniform float u;
  void main(){ vec4 a = vec4(gl_FragCoord.xyxy * 0.001 + u); vec4 b = vec4(1.0001, 0.9999, 1.0002, 0.9998);
    for (int i = 0; i < ${k}; i++) { a = a * b + vec4(0.0001); }
    o = a; }`;
  const prog = (src) => {
    const pr = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, src]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(pr, sh);
    }
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); return pr;
  };
  const vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const px = new Uint8Array(4);
  const time = (k, n) => {
    const pr = prog(fs(k)); gl.useProgram(pr);
    const loc = gl.getUniformLocation(pr, 'u');
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { gl.uniform1f(loc, i); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    return (performance.now() - t0) / n;
  };
  const passMs = time(1, Math.max(5, reps));
  const msK = time(K, reps);
  const flops = K * 4 * 2 * w * h;
  const gflops = flops / (Math.max(1e-3, msK - passMs) * 1e6);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { w, h, K, passMs, msK, gflops, fillMpix: (w * h) / (passMs * 1e3) };
}
