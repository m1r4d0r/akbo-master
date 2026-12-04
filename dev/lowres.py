# 큰 그림 묶음을 오선 간격 6~7픽셀로 줄인 묶음을 만든다(작게 저장된 악보 그림 흉내): python3 lowres.py [원본 묶음 줄인 묶음]...
# 인자가 없으면 KH→KL, A→AL, H→HL, E→EL 을 만든다.
import glob, os, shutil, json, sys
from PIL import Image

def make(src, dst):
    os.makedirs('cases/' + dst, exist_ok=True)
    n = 0
    for f in sorted(glob.glob('cases/' + src + '/*.png')):
        name = os.path.basename(f)[:-4]
        j = json.load(open(f[:-4] + '.json'))
        scale, dsf = j['opt']['scale'], j['opt'].get('dsf', 1)
        if scale * dsf < 50: continue
        sp = 0.18 * scale * dsf
        target = 6.1 if n % 2 == 0 else 7.0
        im = Image.open(f).convert('L')
        k = target / sp
        im2 = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS if n % 4 < 2 else Image.BOX)
        im2.save('cases/' + dst + '/' + name + '.png')
        shutil.copy(f[:-4] + '.json', 'cases/' + dst + '/' + name + '.json')
        n += 1
    print(dst, n)

pairs = sys.argv[1:] or ['KH', 'KL', 'A', 'AL', 'H', 'HL', 'E', 'EL']
for i in range(0, len(pairs), 2):
    make(pairs[i], pairs[i + 1])
