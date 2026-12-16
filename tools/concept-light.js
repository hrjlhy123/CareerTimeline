// Build a relief map from the original artwork once. Keep the image underneath
// at its native resolution and composite just the changing light over it.
const vertex = `#version 300 es
out vec2 uv;
void main() {
    uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D source;
uniform bool bake;
uniform vec2 lamp;

// Artwork coordinates, independent of window size. The larger features have
// real profiles so that dark paint is not mistaken for a deep groove.
float bevel(vec2 p, vec2 center, vec2 halfSize, float radius, float slope) {
    vec2 d = abs(p - center) - halfSize + radius;
    float distanceToEdge = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
    return 1.0 - smoothstep(-slope, 0.0, distanceToEdge);
}

float valueAt(float lod) {
    return dot(textureLod(source, uv, lod).rgb, vec3(0.299, 0.587, 0.114));
}

vec4 relief() {
    vec2 p = uv * vec2(1080.0, 607.5);
    float brass = bevel(p, vec2(562,121), vec2(248,59), 14.0, 7.0);
    float slot = bevel(p, vec2(561,124), vec2(205,27), 9.0, 5.0);
    float wood = bevel(p, vec2(617,381), vec2(313,173), 9.0, 5.0)
               - bevel(p, vec2(617,381), vec2(301,161), 6.0, 5.0);
    float belt = bevel(p, vec2(230,378), vec2(45,171), 13.0, 6.0);
    float plate = bevel(vec2(p.x, mod(p.y - 245.0, 64.0)), vec2(230,32),
                        vec2(43,26), 6.0, 4.0) * step(245.0, p.y) * step(p.y, 501.0);
    float hardware = max(max(belt, brass), wood);
    float coarse = valueAt(4.0);
    float grain = valueAt(1.5);
    float fine = valueAt(0.0);
    float height = 4.0 * wood + 6.0 * brass - 3.8 * slot + 3.0 * belt + 4.0 * plate;
    height += (grain - coarse) * mix(0.44, 2.3, hardware);
    height += (fine - grain) * mix(0.20, 0.72, hardware);
    vec2 slope = vec2(dFdx(height) / dFdx(p.x), dFdy(height) / dFdy(p.y));
    vec3 normal = normalize(vec3(-slope, 1.0));
    // RG encodes the normal, B the surface gloss, A the relative height.
    return vec4(normal.xy * 0.5 + 0.5, 0.76 * brass + 0.28 * belt + 0.16 * wood,
                clamp(0.14 + height * 0.1, 0.0, 1.0));
}

void main() {
    if (bake) {
        color = relief();
        return;
    }
    vec2 point = vec2(uv.x, 1.0 - uv.y);
    vec4 surface = texture(source, point);
    vec2 xy = surface.rg * 2.0 - 1.0;
    vec3 n = vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    vec3 ray = vec3((lamp - point) * vec2(1.78, 1.0), 0.58 - 0.07 * surface.a);
    vec3 light = normalize(ray);
    vec3 halfway = normalize(light + vec3(0.0, 0.0, 1.0));
    float diffuse = dot(n, light) - light.z;
    float specular = pow(max(0.0, dot(n, halfway)), 48.0) * surface.b;
    float falloff = 1.0 / (1.0 + 1.7 * dot(ray.xy, ray.xy));
    float intensity = 0.52 * diffuse + 0.62 * specular * falloff + 0.14 * falloff - 0.085;
    float alpha = min(abs(intensity), 0.55);
    vec3 tint = intensity > 0.0 ? vec3(1.0, 0.86, 0.58) : vec3(0.08, 0.037, 0.01);
    color = vec4(tint * alpha, alpha);
}`;

function compile(gl, program, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
}

function texture(gl) {
    const result = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, result);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return result;
}

export function createConceptLight(canvas, image) {
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false });
    if (!gl || image.naturalWidth > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;

    const program = gl.createProgram();
    compile(gl, program, gl.VERTEX_SHADER, vertex);
    compile(gl, program, gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.warn("Concept lighting unavailable", gl.getProgramInfoLog(program));
        gl.deleteProgram(program);
        return null;
    }

    // The detailed source image is only needed during this first pass.
    canvas.width = 1920;
    canvas.height = 1080;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    const bake = gl.getUniformLocation(program, "bake");
    const lamp = gl.getUniformLocation(program, "lamp");
    const relief = texture(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, relief, 0);
    const art = texture(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(bake, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteTexture(art);

    gl.bindTexture(gl.TEXTURE_2D, relief);
    gl.uniform1i(bake, 0);
    return (x, y) => {
        gl.uniform2f(lamp, x, y);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
}
