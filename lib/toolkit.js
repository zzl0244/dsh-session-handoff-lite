/**
 * 极小的工具工具箱（零依赖）。
 *
 * 为什么自己写而不用宿主导出的 `defineTool`：那需要裸导入 `@deepseek-ai/...`，
 * 而 profile / workspace 插件是普通 Node 解析加载的，裸导入必须从插件自己的目录解析。
 * 本插件因此只依赖 `node:*` 与自己的文件。
 *
 * 交付给注册表的形状与宿主一致：
 *   { name, description, parameters, output: { schema, render }, execute }
 *
 * @module dsh-session-handoff/toolkit
 */

/**
 * 造一个可直接注册的工具定义。
 *
 * 关键点：**结果投影发生在副作用之后、返回之前**。
 * 注册表用 `additionalProperties: false` 校验返回值，一个没声明的字段就会让整次调用失败，
 * 而那时会话可能已经建好、消息可能已经送达 —— 报错与副作用对不上号。
 * 所以这里先按 `output.schema` 投影，把那类失败变成不可能。
 *
 * @param {object} options - 工具定义。
 * @param {string} options.name - 模型可见的工具名。
 * @param {string} options.description - 模型可见的说明。
 * @param {object} [options.parameters] - 参数的原始 JSON Schema。
 * @param {{schema: object, render: (args: object, value: object) => Array<object>}} options.output - 返回契约与渲染器。
 * @param {(args: object, exec: object) => Promise<object>} options.execute - 工具主体。
 * @returns {object} 可注册的工具定义。
 */
export function defineTool(options) {
  if (typeof options?.name !== 'string' || options.name === '') {
    throw new Error('tool definition needs a non-empty name');
  }
  if (typeof options.description !== 'string' || options.description === '') {
    throw new Error(`tool "${options.name}" needs a description`);
  }
  if (options.output?.schema === undefined) {
    throw new Error(`tool "${options.name}" must declare output.schema`);
  }
  if (typeof options.output?.render !== 'function') {
    throw new Error(`tool "${options.name}" must declare output.render`);
  }
  const parameters = options.parameters ?? { type: 'object', properties: {}, additionalProperties: false };
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: options.output.schema,
      render: (args, value) => options.output.render(args, value),
    },
    async execute(args, exec) {
      const violations = validateArgs(parameters, args);
      if (violations.length > 0) throw new Error(`invalid arguments: ${violations.join('; ')}`);
      return projectToSchema(await options.execute(args, exec), options.output.schema);
    },
  };
}

/**
 * 只保留声明过的字段。
 *
 * schema 就是契约：没声明的字段在这里被丢掉，而不是送进校验器把整次调用判失败。
 * `null` / `undefined` 视为缺省 —— 可选键是「不出现」，不是「出现且为 null」。
 *
 * @param {unknown} value - 工具主体返回的值。
 * @param {object} schema - 声明的输出 schema。
 * @returns {unknown} 投影后的值。
 */
export function projectToSchema(value, schema) {
  if (value === undefined || value === null) return value;
  if (schema?.type === 'array' && Array.isArray(value)) {
    if (schema.items === undefined) return value;
    return value.map((item) => projectToSchema(item, schema.items));
  }
  if (schema?.type === 'object' && isPlainObject(value) && isPlainObject(schema.properties)) {
    const projected = {};
    for (const key of Object.keys(schema.properties)) {
      const item = value[key];
      if (item === undefined || item === null) continue;
      projected[key] = projectToSchema(item, schema.properties[key]);
    }
    return projected;
  }
  return value;
}

/**
 * 校验参数是否符合声明的 schema（够用即可：类型、必填、枚举、额外键）。
 *
 * @param {object} schema - 参数 schema。
 * @param {unknown} args - 模型给的参数。
 * @returns {string[]} 违规说明，空数组表示通过。
 */
export function validateArgs(schema, args) {
  const violations = [];
  if (!isPlainObject(args)) return ['arguments must be an object'];
  const properties = isPlainObject(schema?.properties) ? schema.properties : {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null) violations.push(`missing "${key}"`);
  }
  if (schema?.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) violations.push(`unexpected "${key}"`);
    }
  }
  for (const [key, spec] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const type = spec?.type;
    if (type === 'string' && typeof value !== 'string') violations.push(`"${key}" must be a string`);
    if (type === 'boolean' && typeof value !== 'boolean') violations.push(`"${key}" must be a boolean`);
    if (type === 'integer' && !Number.isInteger(value)) violations.push(`"${key}" must be an integer`);
    if (type === 'number' && typeof value !== 'number') violations.push(`"${key}" must be a number`);
    if (Array.isArray(spec?.enum) && !spec.enum.includes(value)) {
      violations.push(`"${key}" must be one of ${spec.enum.join('|')}`);
    }
  }
  return violations;
}

/**
 * @param {unknown} value - 候选值。
 * @returns {boolean} 是否是普通对象。
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
