"""Render the original exercise illustrations with Pillow."""

from dataclasses import dataclass, replace
from math import hypot
from pathlib import Path

from PIL import Image, ImageDraw


Point = tuple[float, float]
WIDTH, HEIGHT, SCALE = 300, 242, 2
INK, SHIRT, SHORTS = '#23313c', '#325b58', '#263b48'
SKIN, SHADE, FABRIC = '#bd7951', '#a86343', '#44616c'
ACCENT, ACCENT_SKIN, ACCENT_SHORTS = '#a2391e', '#c17b46', '#a14f2d'
OUTPUT = Path(__file__).resolve().parents[1] / 'public' / 'images' / 'exercises' / 'original'


def point(first: Point, second: Point, position: float) -> Point:
    return (first[0] + (second[0] - first[0]) * position, first[1] + (second[1] - first[1]) * position)


@dataclass(frozen=True)
class Pose:
    head: Point
    shoulder: Point
    hip: Point
    near_arm: tuple[Point, Point]
    far_arm: tuple[Point, Point]
    near_leg: tuple[Point, Point, Point]
    far_leg: tuple[Point, Point, Point]
    weights: str = ''
    equipment: str = ''
    side: bool = False
    frontal: bool = False
    arrows: tuple[tuple[Point, Point], ...] = ()


class Diagram:
    def __init__(self):
        self.image = Image.new('RGB', (WIDTH * SCALE, HEIGHT * SCALE), '#faf6ef')
        self.draw = ImageDraw.Draw(self.image)
        self.line((32, 216), (268, 216), '#dcd4c7', 1.2)
        self.ellipse((150, 218), 71, 3, '#eee6d9')

    def scaled(self, points):
        return [(round(x * SCALE), round(y * SCALE)) for x, y in points]

    def ellipse(self, center, rx, ry, color):
        x, y = center
        self.draw.ellipse(self.scaled(((x - rx, y - ry), (x + rx, y + ry))), fill=color)

    def polygon(self, points, color):
        self.draw.polygon(self.scaled(points), fill=color)

    def line(self, a, b, color, width):
        self.draw.line(self.scaled((a, b)), fill=color, width=round(width * SCALE))

    def segment(self, a, b, start, end, color):
        length = max(1, hypot(b[0] - a[0], b[1] - a[1]))
        dx, dy = (b[1] - a[1]) / length, (a[0] - b[0]) / length
        self.polygon(((a[0] + dx * start, a[1] + dy * start), (b[0] + dx * end, b[1] + dy * end),
                      (b[0] - dx * end, b[1] - dy * end), (a[0] - dx * start, a[1] - dy * start)), color)
        self.ellipse(a, start, start, color)
        self.ellipse(b, end, end, color)

    def leg(self, hip, knee, ankle, toe, cloth, skin, near):
        hem = point(hip, knee, .54)
        self.segment(hem, knee, 8.5, 7.2, skin)
        self.segment(knee, point(knee, ankle, .33), 7.2, 8, skin)
        self.segment(point(knee, ankle, .33), ankle, 8, 4.5, skin)
        self.segment(hip, hem, 12.4, 9.5, cloth)
        shoe = INK if near else '#53616b'
        self.segment(ankle, toe, 5.2, 3.5, shoe)
        self.line((toe[0] - 2, toe[1] + 2.1), (toe[0] + 2, toe[1] + 2.1), '#eee6d9', .9)

    def arm(self, shoulder, elbow, wrist, skin, cloth):
        sleeve = point(shoulder, elbow, .30)
        self.segment(shoulder, sleeve, 8.6, 6.2, cloth)
        self.segment(sleeve, elbow, 5.8, 4.8, skin)
        self.segment(elbow, wrist, 4.8, 3.7, skin)
        self.ellipse(wrist, 4.6, 5, skin)

    def dumbbell(self, center, vertical=False):
        x, y = center
        if vertical:
            self.segment((x, y - 11), (x, y + 10), 1.7, 1.7, '#69767d')
            for offset in (-9, 10):
                self.polygon(((x - 8, y + offset - 4), (x + 8, y + offset - 4),
                              (x + 7, y + offset + 4), (x - 7, y + offset + 4)), INK)
        else:
            self.segment((x - 9, y), (x + 9, y), 1.6, 1.6, '#69767d')
            for offset in (-8, 8):
                self.segment((x + offset, y - 4), (x + offset, y + 4), 3.1, 3.1, INK)

    def arrow(self, a, b):
        length = hypot(b[0] - a[0], b[1] - a[1])
        dx, dy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
        base = b[0] - 6 * dx, b[1] - 6 * dy
        self.line(a, b, ACCENT, 1.7)
        self.line((base[0] - 3 * dy, base[1] + 3 * dx), b, ACCENT, 1.7)
        self.line((base[0] + 3 * dy, base[1] - 3 * dx), b, ACCENT, 1.7)

    def render(self, pose):
        head, shoulder, hip = pose.head, pose.shoulder, pose.hip
        spread, offset = (15, 10) if pose.frontal else (6, 3)
        near_hip, far_hip = (hip[0] + offset, hip[1] + 2), (hip[0] - offset, hip[1] - 2)
        near_shoulder = shoulder[0] + spread, shoulder[1] + 3
        far_shoulder = shoulder[0] - spread, shoulder[1] - 1

        if pose.equipment == 'wall':
            self.polygon(((221, 30), (241, 30), (241, 215), (221, 215)), '#e8dfd2')
            self.line((221, 30), (221, 216), '#c4b6a5', 2)
        if pose.equipment == 'bench':
            self.segment((115, 155), (177, 155), 4, 4, '#a59786')
            self.line((129, 156), (129, 212), '#b5a896', 4)
            self.line((170, 156), (170, 212), '#b5a896', 4)
            self.segment((139, 148), (132, 84), 4, 4, '#a59786')

        self.leg(far_hip, *pose.far_leg, FABRIC, SHADE, False)
        self.arm(far_shoulder, *pose.far_arm, SHADE, '#294542')
        if pose.weights == 'pair':
            self.dumbbell(pose.far_arm[-1])

        neck = point(head, shoulder, .34)
        self.segment(neck, shoulder, 6.3, 7.8, SKIN)
        waist = point(shoulder, hip, .7)
        self.segment(shoulder, waist, 17 if pose.frontal else 12.8, 11, SHIRT)
        self.segment(waist, hip, 11, 12.2, SHIRT)
        self.segment(point(waist, hip, .45), hip, 11.4, 11.8, SHORTS)
        self.line(point(shoulder, hip, .25), point(shoulder, hip, .60), '#648581', 1.1)

        self.ellipse(head, 9.4, 11.1, SKIN)
        x, y = head
        self.ellipse((x - 2 if not pose.frontal else x, y - 5), 8.9, 7.1, INK)
        if not pose.frontal:
            self.polygon(((x + 7, y - 1), (x + 11, y + 2), (x + 6, y + 4)), SKIN)
            self.ellipse((x + 4, y + .2), .85, .85, INK)
        else:
            self.ellipse((x - 3, y + .4), .75, .75, INK)
            self.ellipse((x + 3, y + .4), .75, .75, INK)

        self.leg(near_hip, *pose.near_leg, ACCENT_SHORTS if pose.side else SHORTS, ACCENT_SKIN if pose.side else SKIN, True)
        self.arm(near_shoulder, *pose.near_arm, SKIN, SHIRT)
        if pose.weights:
            grip = pose.near_arm[-1]
            self.dumbbell(grip, vertical=pose.weights == 'goblet')
        for a, b in pose.arrows:
            self.arrow(a, b)


def save(name, pose, mirror=False):
    diagram = Diagram()
    diagram.render(pose)
    image = diagram.image.transpose(Image.Transpose.FLIP_LEFT_RIGHT) if mirror else diagram.image
    image.resize((420, 339), Image.Resampling.LANCZOS).save(OUTPUT / f'{name}.webp', quality=88, method=6)


def pair(name, first, second):
    save(name + '-a', first)
    save(name + '-b', second)


def sides(name, first, second=None):
    for side in ('left', 'right'):
        save(name + '-' + side + '-a', first, side == 'left')
        if second:
            save(name + '-' + side + '-b', second, side == 'left')


def squat(height, grip='goblet'):
    if height == 'stand':
        head, shoulder, hip = (145, 36), (143, 66), (141, 119)
        near_knee, far_knee = (151, 163), (128, 161)
    elif height == 'pulse':
        head, shoulder, hip = (139, 72), (132, 99), (107, 150)
        near_knee, far_knee = (159, 163), (137, 154)
    else:
        head, shoulder, hip = (137, 80), (129, 109), (106, 163)
        near_knee, far_knee = (158, 169), (134, 161)
    if grip:
        near_arm = (shoulder[0] + 26, shoulder[1] + 29), (shoulder[0] + 27, shoulder[1] + 1)
        far_arm = (shoulder[0] + 15, shoulder[1] + 28), (shoulder[0] + 23, shoulder[1] - 4)
    else:
        near_arm = (shoulder[0] + 30, shoulder[1] + 6), (shoulder[0] + 58, shoulder[1] + 5)
        far_arm = (shoulder[0] + 31, shoulder[1]), (shoulder[0] + 59, shoulder[1] - 1)
    return Pose(head, shoulder, hip, near_arm, far_arm, (near_knee, (145, 207), (161, 212)),
                (far_knee, (123, 201), (136, 207)), weights=grip)


def hinge(low, weights='pair'):
    if low:
        return Pose((180, 73), (155, 86), (109, 115), ((156, 123), (154, 160)), ((141, 119), (141, 151)),
                    ((134, 161), (129, 207), (145, 212)), ((119, 153), (112, 200), (126, 205)), weights=weights)
    return Pose((132, 36), (128, 65), (126, 118), ((135, 105), (141, 141)), ((117, 101), (117, 137)),
                ((133, 163), (133, 207), (151, 212)), ((113, 160), (111, 201), (127, 206)), weights=weights)


def lunge(low, weights='pair'):
    if low:
        return Pose((144, 78), (140, 105), (132, 157), ((148, 144), (151, 175)), ((130, 142), (126, 173)),
                    ((176, 157), (173, 207), (187, 212)), ((113, 197), (77, 192), (73, 212)), weights=weights, side=bool(weights))
    return Pose((144, 42), (140, 69), (132, 119), ((148, 111), (148, 143)), ((128, 106), (124, 139)),
                ((161, 158), (173, 207), (187, 212)), ((112, 165), (77, 192), (73, 212)), weights=weights, side=bool(weights))


def ankle_rock(forward):
    shift = 13 if forward else 0
    return Pose((147 + shift, 85), (139 + shift, 110), (117 + shift, 152),
                ((150 + shift, 140), (171 + shift, 153)), ((138 + shift, 135), (159 + shift, 150)),
                ((171 + shift, 162), (174, 207), (190, 212)), ((105 + shift, 196), (68, 194), (64, 212)),
                side=True, arrows=(((196, 153), (213, 153)),) if forward else ())


def knee_warmup(move):
    shift = 5 if move else 0
    return Pose((158, 89 + shift), (144, 113 + shift), (122, 142), ((155, 146), (151 + shift, 168)),
                ((125, 144), (120 + shift, 167)), ((148 + shift, 172), (145, 209), (159, 212)),
                ((120 + shift, 171), (118, 208), (129, 213)), frontal=True,
                arrows=(((177, 168), (183, 155)), ((176, 175), (167, 179))) if move else ())


def hip_squat():
    return Pose((140, 81), (140, 108), (135, 166), ((169, 146), (146, 137)), ((114, 149), (139, 135)),
                ((171, 158), (185, 207), (196, 212)), ((99, 159), (88, 207), (77, 212)), frontal=True,
                arrows=(((117, 186), (153, 186)),))


OVERHEAD_MARCH = Pose((139, 65), (134, 91), (139, 132), ((144, 56), (145, 21)), ((122, 55), (125, 21)),
                     ((184, 121), (184, 159), (198, 164)), ((143, 161), (140, 207), (154, 212)), weights='pair', side=True)


def calf_raise(raised, single=False, weights='pair'):
    dy = 11 if raised else 0
    near_leg = ((150, 160 - dy), (149, 206 - dy), (163, 212))
    far_leg = ((125, 161 - dy), (126, 202 - dy), (140, 208))
    if single:
        return Pose((156, 36 - dy), (149, 65 - dy), (145, 118 - dy), ((176, 87 - dy), (218, 74 - dy)),
                    ((166, 82 - dy), (215, 67 - dy)), near_leg, ((131, 157 - dy), (105, 174 - dy), (112, 184 - dy)),
                    equipment='wall', side=True)
    return Pose((149, 36 - dy), (143, 64 - dy), (139, 118 - dy), ((153, 110 - dy), (153, 144 - dy)),
                ((128, 104 - dy), (125, 139 - dy)), near_leg, far_leg, weights=weights)


QUAD = Pose((150, 36), (146, 66), (148, 119), ((132, 100), (115, 139)), ((182, 82), (207, 70)),
            ((145, 166), (115, 140), (111, 127)), ((153, 164), (156, 208), (171, 212)), side=True)
HAMSTRING = Pose((178, 83), (156, 103), (108, 132), ((151, 140), (155, 166)), ((134, 135), (137, 152)),
                 ((144, 172), (179, 207), (187, 195)), ((113, 166), (101, 207), (116, 212)), side=True)
GLUTE = Pose((169, 75), (151, 104), (112, 139), ((177, 120), (219, 109)), ((165, 113), (217, 93)),
             ((124, 170), (160, 153), (174, 152)), ((164, 163), (150, 207), (167, 212)), equipment='wall', side=True)
CALF_STRETCH = Pose((170, 59), (157, 88), (132, 135), ((161, 118), (168, 146)), ((151, 120), (154, 143)),
                    ((112, 169), (85, 207), (99, 212)), ((161, 158), (173, 201), (189, 207)), side=True)


def press(overhead, seated=False):
    dy = 25 if seated else 0
    shoulder = (148, 70 + dy)
    arm_a = ((169, 62 + dy), (170, 26 + dy)) if overhead else ((174, 91 + dy), (174, 66 + dy))
    arm_b = ((127, 59 + dy), (126, 24 + dy)) if overhead else ((122, 90 + dy), (121, 66 + dy))
    legs = (((179, 155), (173, 208), (188, 212)), ((130, 155), (124, 208), (137, 213))) if seated else (
        ((163, 163), (169, 206), (184, 212)), ((131, 163), (125, 206), (136, 212)))
    return Pose((148, 44 + dy), shoulder, (146, 122 + dy), arm_a, arm_b, *legs, weights='pair',
                equipment='bench' if seated else '', frontal=True)


def knee_push_up(low):
    head, shoulder, hip = ((211, 160), (183, 177), (138, 190)) if low else ((204, 117), (178, 134), (138, 165))
    return Pose(head, shoulder, hip, ((161 if low else 185, 184), (188, 210)), ((151 if low else 173, 181), (175, 205)),
                ((101, 207), (70, 183), (61, 178)), ((91, 200), (62, 178), (54, 173)))


PLANK = Pose((224, 147), (194, 148), (139, 159), ((192, 210), (232, 212)), ((181, 205), (213, 205)),
             ((100, 178), (56, 194), (55, 212)), ((88, 172), (50, 191), (48, 206)))


def dead_bug(lowered):
    near_arm = ((188, 175), (220, 180)) if lowered else ((147, 152), (144, 119))
    far_leg = ((93, 178), (52, 188), (40, 189)) if lowered else ((99, 150), (56, 153), (50, 139))
    return Pose((172, 198), (144, 198), (99, 198), near_arm, ((139, 156), (139, 123)),
                ((104, 157), (68, 156), (62, 141)), far_leg)


def bird_dog(reach):
    far_arm = ((197, 145), (229, 144)) if reach else ((162, 173), (165, 207))
    near_leg = ((73, 148), (35, 148), (28, 153)) if reach else ((111, 205), (75, 208), (64, 212))
    return Pose((194, 124), (168, 145), (117, 151), ((179, 176), (180, 209)), far_arm,
                near_leg, ((104, 202), (70, 205), (58, 209)))


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    sides('calf-rock', ankle_rock(False), ankle_rock(True))
    pair('knee-warmup', knee_warmup(False), knee_warmup(True))
    save('hip-squat-a', hip_squat())
    save('hip-squat-b', hip_squat(), mirror=True)
    save('overhead-march-a', OVERHEAD_MARCH, mirror=True)
    save('overhead-march-b', OVERHEAD_MARCH)
    pair('goblet-squat', squat('stand'), squat('low'))
    pair('dumbbell-rdl', hinge(False), hinge(True))
    sides('dumbbell-lunge', lunge(False), lunge(True))
    pair('dumbbell-calf', calf_raise(False), calf_raise(True))
    sides('single-calf', calf_raise(False, single=True), calf_raise(True, single=True))
    sides('quad-stretch', QUAD)
    sides('hamstring-stretch', HAMSTRING)
    sides('wall-glute-stretch', GLUTE)
    sides('calf-stretch', CALF_STRETCH)
    pair('pulse-squat', squat('low', ''), replace(squat('pulse', ''), arrows=(((82, 159), (82, 145)),)))
    pair('bodyweight-squat', squat('stand', ''), squat('low', ''))
    pair('bodyweight-lunge', lunge(False, ''), lunge(True, ''))
    pair('standing-calf', calf_raise(False, weights=''), calf_raise(True, weights=''))
    pair('standing-dumbbell-press', press(False), press(True))
    pair('seated-dumbbell-press', press(False, seated=True), press(True, seated=True))
    pair('knee-push-up', knee_push_up(False), knee_push_up(True))
    save('plank-a', PLANK)
    pair('dead-bug', dead_bug(False), dead_bug(True))
    pair('bird-dog', bird_dog(False), bird_dog(True))


if __name__ == '__main__':
    main()
