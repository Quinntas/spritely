"""python -m unittest tests/test_deliver.py  (needs forge/requirements.txt)"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

DELIVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "forge", "deliver.py")
PALETTE = [{"name": "cloth", "colors": ["#112244", "#335588", "#77aadd"]}, {"name": "leaf", "colors": ["#113311", "#338833", "#88dd88"]}]


class Deliver(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)

    def run_it(self, pictures, anchors=None, **task):
        base = {"w": 16, "h": 24, "kind": "character", "pivot": {"x": 8, "y": 22}, "figure": 20, "lock": True, "grow": True, "palette": PALETTE,
                "frames": [{"index": i, "clip": "walk"} for i in range(len(pictures))]}
        at = self.home.name
        os.makedirs(os.path.join(at, "final"), exist_ok=True)
        with open(os.path.join(at, "task.json"), "w", encoding="utf-8") as f:
            json.dump({**base, **task}, f)
        for i, picture in enumerate(pictures):
            Image.fromarray(picture, "RGBA").save(os.path.join(at, "final", f"{i:03d}.png"))
        if anchors:
            with open(os.path.join(at, "final", "anchors.json"), "w", encoding="utf-8") as f:
                json.dump(anchors, f)
        done = subprocess.run([sys.executable, DELIVER, "--from", "final"], cwd=at, capture_output=True, text=True)
        if done.returncode:
            return done.stdout, None, []
        with open(os.path.join(at, "out", "result.json"), encoding="utf-8") as f:
            result = json.load(f)
        return done.stdout, result, [np.array(Image.open(os.path.join(at, "out", f"{i:03d}.png"))) for i in range(len(pictures))]

    def figure(self, left=10, wide=8, tall=20, color=(52, 84, 137)):
        """On a canvas of its own, its feet on row 29."""
        p = np.zeros((32, 40, 4), np.uint8)
        p[30 - tall:30, left:left + wide] = (*color, 255)
        return p

    def test_places_feet_on_the_ground_and_keeps_to_the_palette(self):
        first, second = self.figure(), self.figure(wide=9)
        first[2, 35] = (255, 0, 0, 255)
        first[15, 12, 3] = 200
        said, result, out = self.run_it([first, second], {"0": {"hand": [13, 20, 90]}, "1": {"hand": [14, 20]}})
        self.assertEqual((result["w"], result["h"], result["grew"], result["trouble"]), (16, 24, [0, 0, 0, 0], []))
        rows = np.nonzero(out[0][..., 3].any(1))[0]
        self.assertEqual((rows.min(), rows.max()), (3, 22))
        self.assertEqual(set(np.unique(out[0][..., 3])), {0, 255})
        self.assertEqual({tuple(c) for c in out[0][out[0][..., 3] > 0][:, :3]}, {(0x33, 0x55, 0x88)})
        self.assertIn("loose pixels were taken away", said)
        # the hand moved along with the drawing: 14,29 was the root and 8,22 is the pivot
        self.assertEqual(result["anchors"]["0"], {"hand": {"x": 7, "y": 13, "angle": 90}})

    def test_grows_the_canvas_instead_of_cutting(self):
        swing = self.figure(left=2, wide=24)
        _, result, out = self.run_it([self.figure(), swing], {"0": {"hand": [13, 20]}, "1": {"hand": [3, 20]}})
        self.assertGreater(result["grew"][0], 0)
        self.assertEqual(int((out[1][..., 3] > 0).sum()), 24 * 20)
        self.assertEqual(result["pivot"], {"x": 8 + result["grew"][0], "y": 22})
        said, result, _ = self.run_it([self.figure(), swing], grow=False)
        self.assertIsNone(result)
        self.assertIn("NOT DELIVERED: the drawings don't fit", said)

    def test_says_what_is_wrong(self):
        jump = np.roll(self.figure(tall=18), -3, 0)
        _, result, _ = self.run_it([self.figure(tall=18), self.figure(tall=18), jump])
        text = " ".join(result["trouble"])
        for part in ("18 rows tall", "in frames [2]", "Frame 1 is the same picture as frame 0", "no hand for frames [0, 1, 2]"):
            self.assertIn(part, text)

    def test_layers_of_a_background_keep_their_place(self):
        sky = np.full((16, 32, 4), (52, 84, 137, 255), np.uint8)
        sky[3, 5] = (120, 170, 221, 255)
        hills = np.zeros((16, 32, 4), np.uint8)
        hills[10:, 4:12] = (52, 137, 50, 255)
        frames = [{"index": 0, "clip": "sky"}, {"index": 1, "clip": "hills"}]
        task = {"w": 32, "h": 16, "kind": "background", "figure": 0, "alone": True, "sky": 0, "frames": frames, "pivot": {"x": 16, "y": 15}, "grow": False}
        _, result, out = self.run_it([sky, hills], **task)
        self.assertEqual(result["trouble"], [])
        self.assertEqual((int((out[0][..., 3] > 0).sum()), int((out[1][10:, 4:12, 3] > 0).sum()), int((out[1][..., 3] > 0).sum())), (512, 48, 48))
        for bad, why in (([hills, hills], "has to fill the whole canvas"), ([sky, sky], "would hide every layer"), ([sky[:12], hills[:12]], "keep its place on the canvas")):
            said, result, _ = self.run_it(bad, **task)
            self.assertIsNone(result)
            self.assertIn(why, said)
        slope = np.zeros((16, 32, 4), np.uint8)
        for x in range(32):
            slope[15 - x // 3:, x] = (52, 137, 50, 255)
        _, result, _ = self.run_it([sky, slope], **task)
        self.assertIn("hills shows a seam", " ".join(result["trouble"]))

    def test_an_outfit_stays_where_it_is_worn(self):
        helmet = np.zeros((24, 16, 4), np.uint8)
        helmet[2:6, 5:12] = (52, 84, 137, 255)
        os.makedirs(os.path.join(self.home.name, "input", "body"))
        Image.fromarray(np.full((24, 16, 4), (200, 40, 40, 255), np.uint8), "RGBA").save(os.path.join(self.home.name, "input", "body", "000.png"))
        _, result, out = self.run_it([helmet, np.zeros_like(helmet)], kind="outfit", alone=True, grow=False)
        self.assertEqual(result["trouble"], ["Nothing is worn in frames [1]."])
        self.assertEqual((out[0][..., 3] > 0).tolist(), (helmet[..., 3] > 0).tolist())
        with Image.open(os.path.join(self.home.name, "out", "look.png")) as look:
            self.assertIn((200, 40, 40), {c for _, c in look.convert("RGB").getcolors(100000)})

    def test_parts_share_one_place_and_bring_their_joints(self):
        whole, claw = self.figure(wide=12), np.zeros((32, 40, 4), np.uint8)
        claw[12:16, 20:30] = (52, 84, 137, 255)
        frames = [{"index": 0, "clip": "design"}, {"index": 1, "clip": "claw"}]
        _, result, out = self.run_it([whole, claw], {"1": {"joint": [21, 14]}}, kind="boss", alone=True, w=40, h=32, pivot={"x": 20, "y": 29}, frames=frames)
        self.assertEqual(result["anchors"]["1"], {"joint": {"x": 21, "y": 14}})
        self.assertEqual((out[1][..., 3] > 0).tolist(), (claw[..., 3] > 0).tolist())
        self.assertEqual(result["trouble"], [])

    def test_a_tile_has_to_fill_its_canvas(self):
        full = np.full((16, 16, 4), (52, 137, 50, 255), np.uint8)
        _, result, out = self.run_it([full], w=16, h=16, kind="tile", figure=0)
        self.assertEqual({tuple(c) for c in out[0].reshape(-1, 4)}, {(0x33, 0x88, 0x33, 255)})
        said, result, _ = self.run_it([full[:12]], w=16, h=16, kind="tile", figure=0)
        self.assertIsNone(result)
        self.assertIn("a tile fills its canvas", said)


if __name__ == "__main__":
    unittest.main()
