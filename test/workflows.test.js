const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const repoRoot = path.resolve(__dirname, '..');
const workflowsDir = path.join(repoRoot, '.github', 'workflows');
const docsDir = path.join(repoRoot, 'site', 'docs', 'workflows');
const readmePath = path.join(repoRoot, 'README.md');
const ciWorkflowPath = path.join(workflowsDir, 'ci.yml');

// Publish workflows push artifacts to external registries (pub.dev, brickhub.dev)
// and therefore cannot be exercised end-to-end from CI without real credentials.
// They are still validated structurally like every other template below, but they
// are exempt from the "must be exercised by ci.yml" guard.
const PUBLISH_ONLY_TEMPLATES = new Set([
  'dart_pub_publish.yml',
  'flutter_pub_publish.yml',
  'mason_publish.yml',
]);

// Valid types for a `workflow_call` input, per the GitHub Actions schema.
const VALID_INPUT_TYPES = new Set(['string', 'number', 'boolean']);

// The reusable templates advertised in the README quick start. Kept explicit so
// that adding or removing a template is a deliberate, reviewed change and a
// discovery regression can never silently skip a template's validations.
const EXPECTED_TEMPLATES = [
  'dart_package.yml',
  'dart_pub_publish.yml',
  'flutter_package.yml',
  'flutter_pub_publish.yml',
  'jaspr_site.yml',
  'license_check.yml',
  'mason_publish.yml',
  'pana.yml',
  'semantic_pull_request.yml',
  'skills_lint.yml',
  'spell_check.yml',
];

/**
 * Parse a YAML file into a JavaScript object.
 */
function loadYaml(filePath) {
  return yaml.load(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Returns the `on:` trigger mapping for a workflow document.
 *
 * With js-yaml v4 (YAML 1.2 core schema) the key parses as the string "on", but
 * we defensively also handle the YAML 1.1 boolean coercion (`true`) so the tests
 * are resilient to the parser configuration.
 */
function getTriggers(doc) {
  if (!doc || typeof doc !== 'object') return undefined;
  if (doc.on !== undefined) return doc.on;
  if (doc[true] !== undefined) return doc[true];
  return undefined;
}

/**
 * A reusable workflow template is any workflow that declares a `workflow_call`
 * trigger, meaning consumers can reference it via `uses:`.
 */
function isReusableTemplate(doc) {
  const triggers = getTriggers(doc);
  return Boolean(
    triggers &&
    typeof triggers === 'object' &&
    Object.prototype.hasOwnProperty.call(triggers, 'workflow_call'),
  );
}

/**
 * Returns the names of jobs that neither run steps (with a declared runner) nor
 * delegate to another reusable workflow via `uses`.
 */
function findInvalidJobs(doc) {
  const jobs = (doc && doc.jobs) || {};
  return Object.entries(jobs)
    .filter(([, job]) => {
      if (!job || typeof job !== 'object') return true;
      const runsSteps = Array.isArray(job.steps) && job.steps.length > 0;
      const callsWorkflow = typeof job.uses === 'string';
      if (runsSteps) return job['runs-on'] === undefined;
      return !callsWorkflow;
    })
    .map(([name]) => name);
}

/**
 * Returns the `workflow_call` spec for a workflow document, or an empty object
 * when the workflow does not declare one. Single source for the unwrap so the
 * YAML 1.1 fallback in `getTriggers` only has to be handled once.
 */
function workflowCallSpec(doc) {
  return (getTriggers(doc) || {}).workflow_call || {};
}

/**
 * Returns `"name: type"` descriptors for every `workflow_call` input that does
 * not declare a valid type, as required by the GitHub Actions schema.
 */
function findInvalidInputs(doc) {
  const inputs = workflowCallSpec(doc).inputs || {};
  return Object.entries(inputs)
    .filter(
      ([, spec]) =>
        !spec || typeof spec !== 'object' || !VALID_INPUT_TYPES.has(spec.type),
    )
    .map(([name, spec]) => `${name}: ${spec && spec.type}`);
}

/**
 * Returns the declared `workflow_call` input names for a workflow document.
 */
function declaredInputs(doc) {
  return Object.keys(declaredInputsSpec(doc));
}

/**
 * Returns the declared `workflow_call` input specs for a workflow document.
 */
function declaredInputsSpec(doc) {
  return workflowCallSpec(doc).inputs || {};
}

/**
 * Returns the declared `workflow_call` secret names for a workflow document.
 */
function declaredSecrets(doc) {
  const secrets = workflowCallSpec(doc).secrets;
  if (!secrets || typeof secrets !== 'object') return [];
  return Object.keys(secrets);
}

/**
 * Returns every `inputs.<name>` referenced in a workflow's raw source that is
 * not declared under `workflow_call.inputs`.
 *
 * An undeclared reference silently resolves to the empty string at runtime
 * rather than failing, so it can only be caught statically.
 */
function findUndeclaredInputRefs(source, doc) {
  const declared = new Set(declaredInputs(doc));
  const referenced = new Set(
    [...source.matchAll(/inputs\.([A-Za-z0-9_]+)/g)].map((match) => match[1]),
  );
  return [...referenced].filter((name) => !declared.has(name)).sort();
}

/**
 * Returns the `### input_name` headings documented on a docs page.
 */
function documentedNames(markdown) {
  return [...markdown.matchAll(/^###\s+`?([A-Za-z0-9_]+)`?\s*$/gm)].map(
    (match) => match[1],
  );
}

/**
 * Finds a step in a job by a substring of its `name` or `uses`.
 */
function findStep(doc, jobName, needle) {
  const job = (doc.jobs || {})[jobName] || {};
  return (job.steps || []).find(
    (step) =>
      (typeof step.name === 'string' && step.name.includes(needle)) ||
      (typeof step.uses === 'string' && step.uses.includes(needle)),
  );
}

/**
 * Returns every workflow file whose raw source references `needle` (an action
 * name such as `upload-artifact`). Used to prove the hand-maintained wiring
 * lists below stay complete as templates are added.
 */
function workflowsReferencing(needle) {
  return allWorkflowFiles
    .filter((file) =>
      fs.readFileSync(path.join(workflowsDir, file), 'utf8').includes(needle),
    )
    .sort();
}

const allWorkflowFiles = fs
  .readdirSync(workflowsDir)
  .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
  .sort();

const templateFiles = allWorkflowFiles.filter((file) => {
  try {
    return isReusableTemplate(loadYaml(path.join(workflowsDir, file)));
  } catch {
    return false;
  }
});

describe('workflow templates', () => {
  test('the workflows directory exists and contains workflows', () => {
    expect(fs.existsSync(workflowsDir)).toBe(true);
    expect(allWorkflowFiles.length).toBeGreaterThan(0);
  });

  test('at least one reusable workflow template is provided', () => {
    // Guards against a discovery regression that would silently skip every
    // per-template assertion below.
    expect(templateFiles.length).toBeGreaterThan(0);
  });

  test('discovers exactly the expected set of templates', () => {
    // If this fails, a template was added or removed: update EXPECTED_TEMPLATES
    // (and the README quick start + docs) to match.
    expect(templateFiles).toEqual([...EXPECTED_TEMPLATES].sort());
  });

  describe('every workflow file is syntactically valid YAML', () => {
    test.each(allWorkflowFiles)('%s parses without error', (file) => {
      const filePath = path.join(workflowsDir, file);
      expect(() => loadYaml(filePath)).not.toThrow();
      expect(loadYaml(filePath)).not.toBeNull();
    });
  });

  describe.each(templateFiles)('%s', (file) => {
    const doc = loadYaml(path.join(workflowsDir, file));
    const base = file.replace(/\.ya?ml$/, '');

    test('is an object with a human-readable name', () => {
      expect(doc).toBeInstanceOf(Object);
      expect(typeof doc.name).toBe('string');
      expect(doc.name.trim().length).toBeGreaterThan(0);
    });

    test('declares a workflow_call trigger so it can be reused', () => {
      const triggers = getTriggers(doc);
      expect(triggers).toBeTruthy();
      expect(triggers).toHaveProperty('workflow_call');
    });

    test('defines at least one job', () => {
      expect(doc.jobs).toBeInstanceOf(Object);
      expect(Object.keys(doc.jobs).length).toBeGreaterThan(0);
    });

    test('every job runs steps or calls another workflow', () => {
      // A job is valid if it either runs steps (with a declared runner) or
      // delegates to another reusable workflow via `uses`.
      expect(findInvalidJobs(doc)).toEqual([]);
    });

    test('every workflow_call input declares a valid type', () => {
      // GitHub requires an explicit, valid type for reusable-workflow inputs.
      expect(findInvalidInputs(doc)).toEqual([]);
    });

    test('every workflow_call input has a boolean "required" when present', () => {
      const workflowCall = workflowCallSpec(doc);
      const inputs = workflowCall.inputs || {};
      const badRequired = Object.entries(inputs)
        .filter(
          ([, spec]) =>
            spec && 'required' in spec && typeof spec.required !== 'boolean',
        )
        .map(([name]) => name);
      expect(badRequired).toEqual([]);
    });

    test('required inputs do not declare a default', () => {
      const workflowCall = workflowCallSpec(doc);
      const inputs = workflowCall.inputs || {};
      // A default only makes sense for optional inputs.
      const contradictory = Object.entries(inputs)
        .filter(
          ([, spec]) => spec && spec.required === true && 'default' in spec,
        )
        .map(([name]) => name);
      expect(contradictory).toEqual([]);
    });

    test('every declared secret is well-formed', () => {
      const workflowCall = workflowCallSpec(doc);
      const secrets = workflowCall.secrets;
      if (secrets === undefined || secrets === 'inherit') return;
      expect(secrets).toBeInstanceOf(Object);
      const badSecrets = Object.entries(secrets)
        .filter(
          ([, spec]) =>
            !spec ||
            typeof spec !== 'object' ||
            ('required' in spec && typeof spec.required !== 'boolean'),
        )
        .map(([name]) => name);
      expect(badSecrets).toEqual([]);
    });

    test('no step condition references the secrets context', () => {
      // GitHub does not expose `secrets` to `jobs.<id>.steps[*].if`, so such a
      // workflow fails validation. Map the secret to `env` and check that instead.
      const offending = Object.entries(doc.jobs || {}).flatMap(([jobId, job]) =>
        ((job && job.steps) || [])
          .filter((step) => step && /\bsecrets\./.test(String(step.if ?? '')))
          .map((step) => `${jobId}: ${step.name}`),
      );
      expect(offending).toEqual([]);
    });

    test('is documented on the docs site', () => {
      expect(fs.existsSync(path.join(docsDir, `${base}.md`))).toBe(true);
    });

    test('references no undeclared inputs', () => {
      // `${{inputs.foo}}` with no matching workflow_call input resolves to the
      // empty string at runtime instead of failing, so it must be caught here.
      const source = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
      expect(findUndeclaredInputRefs(source, doc)).toEqual([]);
    });

    test('documents every declared input, and documents nothing else', () => {
      // Keeps the docs page and the workflow_call contract in lockstep in both
      // directions: a new input must be documented, and a removed one must not
      // linger in the docs. Declared secrets are documented the same way.
      const markdown = fs.readFileSync(
        path.join(docsDir, `${base}.md`),
        'utf8',
      );
      const documented = new Set(documentedNames(markdown));
      const inputs = declaredInputs(doc);
      const secrets = new Set(declaredSecrets(doc));

      const undocumented = inputs.filter((name) => !documented.has(name));
      expect(undocumented).toEqual([]);

      const declared = new Set([...inputs, ...secrets]);
      const documentedButUndeclared = [...documented].filter(
        (name) => !declared.has(name),
      );
      expect(documentedButUndeclared).toEqual([]);
    });

    test('is advertised in the README quick start', () => {
      const readme = fs.readFileSync(readmePath, 'utf8');
      expect(readme).toContain(`/.github/workflows/${file}@`);
    });
  });
});

describe('ci.yml exercises the templates', () => {
  const ciDoc = loadYaml(ciWorkflowPath);
  const ciSource = fs.readFileSync(ciWorkflowPath, 'utf8');

  // Collect every local template referenced via `uses: ./.github/workflows/*`.
  const localUses = new Set();
  for (const match of ciSource.matchAll(
    /uses:\s*\.\/\.github\/workflows\/([\w.-]+)/g,
  )) {
    localUses.add(match[1]);
  }

  test('ci.yml is valid and defines jobs', () => {
    expect(ciDoc).toBeInstanceOf(Object);
    expect(ciDoc.jobs).toBeInstanceOf(Object);
    expect(Object.keys(ciDoc.jobs).length).toBeGreaterThan(0);
  });

  test('every locally referenced workflow in ci.yml exists', () => {
    const missing = [...localUses].filter(
      (referenced) => !fs.existsSync(path.join(workflowsDir, referenced)),
    );
    expect(missing).toEqual([]);
  });

  const nonPublishTemplates = templateFiles.filter(
    (file) => !PUBLISH_ONLY_TEMPLATES.has(file),
  );

  test.each(nonPublishTemplates)('%s is exercised by ci.yml', (file) => {
    // If this fails, add a verification job to ci.yml, or add the template to
    // PUBLISH_ONLY_TEMPLATES if it genuinely cannot be run in CI.
    expect(localUses.has(file)).toBe(true);
  });

  test.each([...PUBLISH_ONLY_TEMPLATES])(
    'publish-only template %s exists and is a template',
    (file) => {
      expect(templateFiles).toContain(file);
    },
  );
});

describe('docs stay in sync with the templates', () => {
  const docFiles = fs
    .readdirSync(docsDir)
    .filter((file) => file.endsWith('.md'))
    .sort();

  test.each(docFiles)(
    '%s documents an existing workflow template',
    (docFile) => {
      const workflowFile = `${docFile.replace(/\.md$/, '')}.yml`;
      expect(templateFiles).toContain(workflowFile);
    },
  );
});

// Guard against vacuous validators: prove the structural checks actually reject
// the malformed shapes they are meant to catch, so a passing suite above is
// meaningful rather than accidentally trivial.
describe('validators reject malformed workflows', () => {
  test('isReusableTemplate ignores non-reusable workflows', () => {
    expect(isReusableTemplate({ on: { push: null }, jobs: {} })).toBe(false);
    expect(isReusableTemplate({ on: { workflow_call: {} } })).toBe(true);
  });

  test('findInvalidJobs flags jobs without steps, runner, or uses', () => {
    expect(findInvalidJobs({ jobs: { build: {} } })).toEqual(['build']);
    expect(
      findInvalidJobs({ jobs: { build: { steps: [{ run: 'echo hi' }] } } }),
    ).toEqual(['build']); // missing runs-on
    expect(
      findInvalidJobs({
        jobs: { build: { 'runs-on': 'ubuntu-latest', steps: [{ run: 'x' }] } },
      }),
    ).toEqual([]);
    expect(
      findInvalidJobs({ jobs: { call: { uses: './other.yml' } } }),
    ).toEqual([]);
  });

  test('findInvalidInputs flags inputs with missing or invalid types', () => {
    const doc = {
      on: {
        workflow_call: {
          inputs: {
            good: { type: 'string' },
            missing: { required: false },
            wrong: { type: 'object' },
          },
        },
      },
    };
    expect(findInvalidInputs(doc)).toEqual([
      'missing: undefined',
      'wrong: object',
    ]);
  });
});

// Structural validation above proves an input is declared; it does not prove the
// input is actually wired into the step that consumes it. A swapped or dropped
// reference inside a step's `with:` block is invisible to every assertion above,
// so the inputs that feed a specific action are pinned to that action here.
describe('inputs are wired into the steps that consume them', () => {
  const uploadArtifactTemplates = ['dart_package.yml', 'flutter_package.yml'];

  test('uploadArtifactTemplates covers every upload-artifact consumer', () => {
    // Without this guard a new template could adopt upload-artifact and never
    // be checked by the wiring assertion below.
    expect(workflowsReferencing('actions/upload-artifact')).toEqual(
      [...uploadArtifactTemplates].sort(),
    );
  });

  test.each(uploadArtifactTemplates)(
    '%s passes artifact_name and artifact_paths to upload-artifact',
    (file) => {
      const doc = loadYaml(path.join(workflowsDir, file));
      const step = findStep(doc, 'build', 'upload-artifact');
      expect(step).toBeDefined();
      expect(step.with.name).toContain('inputs.artifact_name');
      expect(step.with.path).toContain('inputs.artifact_paths');
      // The upload is skipped rather than failed when no paths are configured.
      expect(String(step.if)).toContain("inputs.artifact_paths != ''");
    },
  );

  const flutterSetupTemplates = [
    'flutter_package.yml',
    'flutter_pub_publish.yml',
    'license_check.yml',
  ];

  // pana.yml also sets up Flutter but does not yet expose flutter_version_file,
  // so it is knowingly excluded from the version-file assertion below. Remove it
  // from this set once that input is added.
  const FLUTTER_VERSION_FILE_EXEMPT = ['pana.yml'];

  test('flutterSetupTemplates covers every flutter-action consumer', () => {
    // Without this guard a new Flutter template could skip the version-file
    // wiring assertion entirely.
    expect(workflowsReferencing('subosito/flutter-action')).toEqual(
      [...flutterSetupTemplates, ...FLUTTER_VERSION_FILE_EXEMPT].sort(),
    );
  });

  test.each(flutterSetupTemplates)(
    '%s passes both Flutter version inputs to flutter-action',
    (file) => {
      const doc = loadYaml(path.join(workflowsDir, file));
      const jobName = Object.keys(doc.jobs)[0];
      const step = findStep(doc, jobName, 'flutter-action');
      expect(step).toBeDefined();
      expect(step.with['flutter-version']).toContain('inputs.flutter_version');
      expect(step.with['flutter-version-file']).toContain(
        'inputs.flutter_version_file',
      );
    },
  );

  const flutterSdkCacheKeyTemplates = [
    'flutter_package.yml',
    'license_check.yml',
  ];

  test('flutterSdkCacheKeyTemplates covers every flutter-action cache-key', () => {
    // Without this guard a new template could set a cache-key that callers
    // cannot override.
    const withCacheKey = workflowsReferencing('subosito/flutter-action').filter(
      (file) => {
        const doc = loadYaml(path.join(workflowsDir, file));
        const jobName = Object.keys(doc.jobs)[0];
        const step = findStep(doc, jobName, 'flutter-action');
        return step.with['cache-key'] !== undefined;
      },
    );
    expect(withCacheKey).toEqual([...flutterSdkCacheKeyTemplates].sort());
  });

  test.each(flutterSdkCacheKeyTemplates)(
    '%s passes flutter_sdk_cache_key to flutter-action',
    (file) => {
      const doc = loadYaml(path.join(workflowsDir, file));
      const jobName = Object.keys(doc.jobs)[0];
      const step = findStep(doc, jobName, 'flutter-action');
      const cacheKey = String(step.with['cache-key']);
      expect(cacheKey).toContain('inputs.flutter_sdk_cache_key ||');
      // An empty input keeps the key callers had before the input existed.
      expect(cacheKey).toContain(
        "format('flutter-:os:-:channel:-:version:-:arch:-:hash:-{0}', hashFiles('**/pubspec.lock'))",
      );
    },
  );

  const dartSetupTemplates = [
    'dart_package.yml',
    'dart_pub_publish.yml',
    'flutter_pub_publish.yml',
    'jaspr_site.yml',
    'license_check.yml',
    'mason_publish.yml',
    'skills_lint.yml',
  ];

  test('dartSetupTemplates covers every setup-dart consumer', () => {
    expect(workflowsReferencing('dart-lang/setup-dart')).toEqual(
      [...dartSetupTemplates].sort(),
    );
  });

  test.each(dartSetupTemplates)('%s passes dart_sdk to setup-dart', (file) => {
    const doc = loadYaml(path.join(workflowsDir, file));
    const jobName = Object.keys(doc.jobs)[0];
    const step = findStep(doc, jobName, 'setup-dart');
    expect(step).toBeDefined();
    expect(String(step.with.sdk)).toContain('inputs.dart_sdk');
  });

  test('license_check.yml derives is_flutter from both Flutter version inputs', () => {
    const doc = loadYaml(path.join(workflowsDir, 'license_check.yml'));
    const isFlutter = String(doc.jobs.build.env.is_flutter);
    expect(isFlutter).toContain("inputs.flutter_version != ''");
    expect(isFlutter).toContain("inputs.flutter_version_file != ''");
  });

  test('flutter_version_file documents its relationship to flutter_version', () => {
    // The docs must clarify how flutter_version_file interacts with
    // flutter_version, either by marking them mutually exclusive or by
    // documenting which one takes precedence.
    for (const file of flutterSetupTemplates) {
      const doc = loadYaml(path.join(workflowsDir, file));
      const spec = declaredInputsSpec(doc).flutter_version_file;
      expect(spec.description).toMatch(/Mutually exclusive|Takes precedence/);
    }
  });
});

// The analyzer and build_runner caches are gated by a `cache` input and keyed on
// OS, SDK version and pubspec.lock. A broken gate or a key that drops one of
// those dimensions is invisible to the structural checks above, so the wiring is
// pinned to each template here.
describe('analyzer and build_runner caches are wired correctly', () => {
  // Maps each cache-enabled template to the resolved-SDK-version expression its
  // cache key must include, so a key that silently drops the SDK dimension (and
  // would survive an SDK bump with stale state) is caught.
  const cacheTemplates = {
    'dart_package.yml': 'steps.dart.outputs.dart-version',
    'flutter_package.yml': 'steps.flutter.outputs.VERSION',
  };

  test('cacheTemplates covers every actions/cache consumer', () => {
    // Without this guard a new template could adopt actions/cache and never be
    // checked by the key assertions below.
    expect(workflowsReferencing('actions/cache')).toEqual(
      Object.keys(cacheTemplates).sort(),
    );
  });

  test.each(Object.keys(cacheTemplates))(
    '%s declares a boolean cache input defaulting to true',
    (file) => {
      const doc = loadYaml(path.join(workflowsDir, file));
      const spec = declaredInputsSpec(doc).cache;
      expect(spec).toBeDefined();
      expect(spec.type).toBe('boolean');
      expect(spec.default).toBe(true);
    },
  );

  test.each(Object.entries(cacheTemplates))(
    '%s gates its analyzer/build cache on inputs.cache and keys it on OS, SDK and pubspec.lock',
    (file, sdkVersionExpr) => {
      const doc = loadYaml(path.join(workflowsDir, file));
      const step = findStep(doc, 'build', 'Cache Analyzer');
      expect(step).toBeDefined();
      expect(step.uses).toContain('actions/cache');
      expect(String(step.if)).toContain('inputs.cache');

      const key = String(step.with.key);
      expect(key).toContain('runner.os');
      expect(key).toContain(sdkVersionExpr);
      expect(key).toContain("hashFiles('**/pubspec.lock')");

      // Both the analyzer byte store and the build_runner cache must be covered.
      const cachedPaths = String(step.with.path);
      expect(cachedPaths).toContain('.dartServer/.analysis-driver');
      expect(cachedPaths).toContain('.dart_tool/build');
    },
  );

  test('dart_package.yml caches the pub cache, which it has no other cache for', () => {
    // The Flutter template gets its pub cache from the Flutter setup action; the
    // Dart template has none unless this step provides it.
    const doc = loadYaml(path.join(workflowsDir, 'dart_package.yml'));
    const step = findStep(doc, 'build', 'Cache Pub Dependencies');
    expect(step).toBeDefined();
    expect(step.uses).toContain('actions/cache');
    expect(String(step.if)).toContain('inputs.cache');
    expect(String(step.with.path)).toContain('.pub-cache');

    const key = String(step.with.key);
    expect(key).toContain('runner.os');
    expect(key).toContain('steps.dart.outputs.dart-version');
    expect(key).toContain("hashFiles('**/pubspec.lock')");
  });
});

// A version pinned in one template and floating in another is invisible to
// every per-file assertion above: each template is internally consistent while
// the family silently drifts apart.
describe('pinned tool versions agree across every template', () => {
  const sources = new Map(
    allWorkflowFiles.map((file) => [
      file,
      fs.readFileSync(path.join(workflowsDir, file), 'utf8'),
    ]),
  );

  /**
   * Maps each distinct captured version to the files that declare it, so a
   * failure names the offending template instead of just a set size.
   */
  function versionsByFile(pattern) {
    const found = new Map();
    for (const [file, source] of sources) {
      for (const match of source.matchAll(pattern)) {
        const version = match[1];
        if (!found.has(version)) found.set(version, []);
        found.get(version).push(file);
      }
    }
    return Object.fromEntries(found);
  }

  test('very_good_cli is pinned to a single version', () => {
    const versions = versionsByFile(/very_good_cli (\d+\.\d+\.\d+)/g);
    expect(Object.keys(versions)).toHaveLength(1);
  });

  test('subosito/flutter-action is pinned to a single ref', () => {
    const versions = versionsByFile(/subosito\/flutter-action@(\S+)/g);
    expect(Object.keys(versions)).toHaveLength(1);
  });

  test('dart-lang/setup-dart is pinned to a single ref', () => {
    const versions = versionsByFile(/dart-lang\/setup-dart@(\S+)/g);
    expect(Object.keys(versions)).toHaveLength(1);
  });
});

// ci.yml calls the templates it verifies. A typo in a `with:` key resolves to
// nothing at runtime rather than failing the call, so the caller's inputs are
// checked against the callee's declared contract here.
describe('ci.yml passes only inputs the target template declares', () => {
  const ciDoc = loadYaml(ciWorkflowPath);
  const callingJobs = Object.entries(ciDoc.jobs || {}).filter(
    ([, job]) =>
      job &&
      typeof job.uses === 'string' &&
      job.uses.startsWith('./.github/workflows/'),
  );

  test('at least one ci.yml job calls a local template', () => {
    // Guards against a discovery regression that would skip every case below.
    expect(callingJobs.length).toBeGreaterThan(0);
  });

  test.each(callingJobs.map(([name]) => name))(
    'job %s passes only declared inputs',
    (jobName) => {
      const job = ciDoc.jobs[jobName];
      const templateFile = job.uses.replace('./.github/workflows/', '');
      const templateDoc = loadYaml(path.join(workflowsDir, templateFile));
      const declared = new Set(declaredInputs(templateDoc));
      const undeclared = Object.keys(job.with || {})
        .filter((key) => !declared.has(key))
        .sort();
      // If this fails, the key is misspelled or the template never declared it.
      expect(undeclared).toEqual([]);
    },
  );
});
