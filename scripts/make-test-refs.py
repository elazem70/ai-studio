#!/usr/bin/env python3
"""生成2张简单的人物参考测试图（验证多参考行布局用）"""
from PIL import Image, ImageDraw

def make_ref(path, bg, shirt, head):
    img = Image.new("RGB", (600, 800), bg)
    d = ImageDraw.Draw(img)
    # 头部
    d.ellipse([210, 80, 390, 300], fill=head)
    # 头发
    d.pieslice([200, 60, 400, 260], 180, 360, fill=(40, 30, 20))
    # 身体（衣服）
    d.rectangle([180, 320, 420, 750], fill=shirt)
    # 脖子
    d.rectangle([270, 290, 330, 340], fill=(230, 190, 160))
    img.save(path, quality=92)
    print("saved", path)

make_ref("/tmp/render/ref-test-1.png", (240, 238, 230), (150, 40, 60), (90, 110, 90))    # 红裙风
make_ref("/tmp/render/ref-test-2.png", (235, 240, 245), (60, 80, 140), (140, 90, 60))    # 牛仔风
