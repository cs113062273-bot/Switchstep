# Reads audit.json from scripts/audit-stations.mjs and checks each 3D
# screenshot of a default journey: every route colour named in the legend must
# be visible, and the routes must not be a speck in an over-zoomed-out view.
# Failure states are skipped: there the interrupted route is drawn faded by
# design and needs a look by eye.
#
# python scripts/audit-pixels.py <auditDir>
import json, sys
from pathlib import Path
from PIL import Image

folder = Path(sys.argv[1])
rows = json.loads((folder / 'audit.json').read_text(encoding='utf-8'))
targets = {'plan': (15, 174, 123), 'fast': (242, 131, 28)}

def count(image, rgb, tolerance=38):
    r0, g0, b0 = rgb
    return sum(1 for r, g, b in image.get_flattened_data() if abs(r - r0) + abs(g - g0) + abs(b - b0) < tolerance)

for row in rows:
    if row.get('mode') != '3d' or not row.get('shot') or row['state'] != 'default':
        continue
    image = Image.open(folder / row['shot']).convert('RGB')
    image.thumbnail((720, 720))
    area = image.width * image.height
    shown = {kind: count(image, rgb) / area for kind, rgb in targets.items()}
    wanted = {item.split(':')[0] for item in row['legend'] if item.split(':')[0] in targets}
    issues = [f'{kind} in legend but {shown[kind]:.4%} of pixels' for kind in wanted if shown[kind] < .0012]
    total = sum(shown.values())
    if total < .001:
        issues.append(f'routes cover only {total:.3%} of the view')
    row['pixels'] = shown
    if issues:
        print(f"{row['shot']} {row['name']} [{row['state']}] " + ' | '.join(issues))
(folder / 'audit.json').write_text(json.dumps(rows, indent=2), encoding='utf-8')
