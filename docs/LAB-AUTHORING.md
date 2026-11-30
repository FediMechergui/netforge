# Authoring school labs

The studio stores mutable drafts and publishes immutable revisions. Capture an initial network, solve it in the
simulator, then capture the reference solution. Solution capture also records the simulation journal needed for
runtime checks. Validation requires the unfinished initial state to fail and the reference solution to pass.
Publication records the engine build; assignments continue to use their selected revision.

## YAML tasks

Open **Lab studio → Author tasks with YAML**. Load the current tasks to export editable YAML, or supply a `tasks`
mapping. Validate and apply replaces the draft's automatic tasks; save the draft to persist the change. Existing
task IDs retain objective mappings and hints. Removed IDs lose those links; manual rubric criteria remain separate.
Concurrent draft edits during validation are detected before applying a response.

```yaml
tasks:
  - id: router-identity
    title: Router identity
    description: Configure the router hostname as Campus.
    points: 10
    assertions:
      - config: { device: R1, path: hostname, equals: Campus }
        feedback_on_fail: Inspect the running hostname.
        misconception: device.identity
      - expression: 'config("R1", "hostname").includes("Campus")'
```

Every native assertion accepts an explicit `kind` field or the short wrapper shown above. Device names and
dependencies are checked against the current draft. Unknown fields are refused, including conditions the engine
cannot grade. The YAML 1.2 subset supports block/flow collections, quoted values, comments and multiline strings.
It rejects anchors, aliases, custom tags, duplicate keys and multiple documents. Inputs are capped at 256 KiB and
the engine's task/assertion limits; validation runs in a bounded worker.

| YAML form | Meaning |
|---|---|
| `state: {device, table, where, field, equals}` | A matching table row; `field` and `equals` add a column constraint |
| `connectivity: {from, to, protocol, expect}` | A real simulated probe; `protocol` aliases `proto` |
| `negative: {connectivity: {from, to}}` | Connectivity must fail |
| `path: {from, to, must_traverse, must_not_traverse}` | Required and excluded devices on the probe's path |
| `counters: {device, interface, field, greater_than}` | A port counter comparison; `less_than` and `equals` also work |
| `timing: {fault, protocol, within_seconds}` | Bounded convergence; seconds convert to milliseconds |
| `expression: 'predicate'` | A bounded read-only JavaScript expression |

Use native `switchport.allowedVlans` for exact allowed-VLAN sets and native `traffic` delay/loss/jitter bounds for
traffic quality checks. Task `depends_on` and `feedback_on_fail` alias `dependsOn` and `feedbackOnFail`; assertion
`feedback_on_fail` aliases `feedback`. Conflicting aliases are refused. Private fault definitions remain separate;
student packages do not expose assertion expressions, solutions or hidden fault schedules.

## Custom predicates

The **Add a check → Read-only JavaScript expression** form and YAML share one interpreter. It parses its own syntax
tree and never uses JavaScript `eval`, `Function`, host modules or a VM context. It has no statement, assignment,
mutation, constructor, prototype, timer, random-number or network access.

| Value or helper | Data returned |
|---|---|
| `devices`, `links` | Structured snapshots; rendered running/startup configuration text is excluded |
| `now` | Simulation time in nanoseconds |
| `device("R1")` | The named device snapshot |
| `config("R1", "hostname")` | Matching configuration AST argument values, as strings |
| `table("SW1", "stp")` | Structured rows of an available device table |

Expressions support finite arithmetic, `===`/`!==`, ordered comparisons, `!`, `&&`, `||`, `??`, conditionals, array
literals and own-property reads. Array `some`, `every`, `find`, `filter` and `map` accept arrow callbacks with a value
and optional index; `includes` and `at` are available too. Strings support `includes`, `startsWith`, `endsWith`,
`trim`, `toLowerCase` and `toUpperCase`. Primitive conversions use `Number`, `String` and `Boolean`. Math supports
`abs`, `floor`, `ceil`, `round`, `min`, `max`, `sqrt` and `trunc`.

```javascript
table("SW1", "stp").some(row => row.vlan === 10 && row.role === "designated")
devices.every(deviceRow => deviceRow.power)
config("R1", "hostname").some(value => value === "Campus")
```

The result must be a Boolean. Limits: 8,192 source characters, 2,048 tokens, 1,024 syntax nodes, 32 parser nesting
levels, 64 tree levels, 10,000 values per collection, 128 state-helper reads and 50,000 evaluation operations.
Collection/string methods charge their input size. A limit produces a review status without a misconception tag;
it cannot earn a passing grade or silently become an incorrect-answer verdict.

Configuration-only expressions can grade saved topology. Expressions reading snapshots, tables or simulation time
require recorded evidence; topology-only submissions mark those checks ungraded for review. Live grading and
isolated submission grading use the same interpreter and structured state. Feedback follows assignment policy.
