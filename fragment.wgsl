struct Output {
    @location(0) outColor : vec4f,
    @location(1) outAlpha : vec4f,
}

@fragment
fn fragmentMain(
@location(0) normal : vec3f,
@builtin(position) pos : vec4f,
) -> Output {
    var output : Output;

    let lightDir = normalize(vec3f(1.0, 1.0, -1.0));
    let lambert = max(dot(normalize(normal), lightDir), 0.0);
    let viewDir = normalize(vec3f(1.0, 1.0, -1.0));
    let halfDir = normalize(lightDir + viewDir);
    let spec = pow(max(dot(normal, halfDir), 0.0), 64.0); // shininess = 64
    let specular = vec3f(0.4, 0.4, 0.4) * spec;

    let ambient = 0.4;
    let baseColor = vec3f(0.85, 0.95, 1.0);

    
    let alpha = 0.1;
    let weight1 = 200.0;
    let weight2 = 0.5;


    let finalColor = baseColor * alpha * weight2 + specular * weight1;

    output.outColor = vec4f(finalColor, 1.0);
    output.outAlpha = vec4f(0.0, 0.0, 0.0, alpha * weight2);

    return output;
}

@fragment
fn fragmentMobile(
    @location(0) normal : vec3f,
    @location(1) @interpolate(flat) plateVisibility : u32,
    @location(2) @interpolate(linear) screenHeight : f32,
) -> @location(0) vec4f {
    let surface = normalize(normal);
    let light = max(dot(surface, normalize(vec3f(-0.38, 0.61, -0.70))), 0.0);
    let bevel = 1.0 - smoothstep(0.22, 0.98, abs(surface.z));

    if (plateVisibility == 0u) {
        let hardware = mix(vec3f(0.50, 0.54, 0.64), vec3f(0.81, 0.85, 0.93), light);
        let opacity = mix(0.32, 0.48, light);
        return vec4f(hardware * opacity, opacity);
    }

    let frost = smoothstep(-0.75, 0.78, screenHeight);
    let face = mix(vec3f(0.77, 0.81, 0.91), vec3f(0.98, 0.99, 1.0), 0.20 + frost * 0.64 + light * 0.16);
    let edge = mix(vec3f(0.59, 0.65, 0.78), vec3f(0.98, 0.99, 1.0), 0.27 + light * 0.73);
    let topGlint = smoothstep(0.47, 0.75, screenHeight) * 0.30;
    let glass = mix(mix(face, edge, bevel), vec3f(1.0), topGlint);
    let opacity = mix(0.94, 0.77, bevel) * f32(plateVisibility) / 255.0;
    return vec4f(glass * opacity, opacity);
}
