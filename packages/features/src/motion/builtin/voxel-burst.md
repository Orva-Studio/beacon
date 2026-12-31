# Voxel Burst

Everything is built from small glossy cubes on a dark mirrored stage: a glowing striker hits the subject, it bursts into hundreds of cubes that fall as rubble, and the same rubble flies up and builds the next thing.

## The world

- **One `THREE.InstancedMesh`** of 900 to 2,500 cubes (`BoxGeometry(0.93, 0.93, 0.93)` on a grid of 1, so thin seams show; roughness 0.42), a colour per cube with slight variation. Only the cubes on a shape's surface.
- **Subjects** are chunky toys, 25 to 35 cubes tall, read at a glance: a rocket, a person with a big head, a phone, a shop. Numbers and icons are pixel art 2 or 3 cubes deep. Bright flat colours: white #f3f6ff, red #ff3b4e, blue #2f8bff, green #17c37b, violet #7c4dff.
- **Stage**: a backdrop from #020618 at the top to royal blue #0a2aa0 at the horizon, then a near-black floor (#0a0d1c at 80 %) over the same cubes mirrored (a group with `scale.y = -1` sharing the instance matrices). A warm key light with soft shadows, a blue rim light, a faint orange pool on the floor.
- **Glow**: draw the canvas small and blurred over itself, additively. Dark vignette.

## The burst

- **The striker**: a small burning voxel star (#ff8a4c) with a tail of cubes, in from off screen, accelerating, over about 0.5 s. The subject leans away just before.
- **The hit**, on the word that breaks: a flash of light, cubes near it lit hot for 0.1 s, one thin ring growing and fading in 0.6 s, a camera shake dying in 0.3 s.
- **The flight** is a function of time, never simulated: `position = p + v·t − g·t²/2` (g about 150), `v` away from the hit, stronger nearer to it, with seeded scatter and spin. The burst travels: a cube starts later the further it is (0.004 s a unit). At the floor (its landing time solved from `v` and g) it hops once, slides and stops: rubble 1 to 4 cubes deep.
- **The rebuild**, 0.5 to 0.7 s after the hit: each cube goes from where it lies to its place in the next shape in 0.36 s, up first with a slight overshoot, then across, turning square and changing colour. The lowest cubes go first. Cubes with no place stay as rubble.
- **Shutter**: in fast moments draw 6 to 8 moments within 0.024 s and average them, so cubes streak.
- One or two bursts in a graphic, on the turns of the story. Between them the subject is whole, held for a second, bobbing gently.

## Camera

A slow push in on the subject; at the hit it drops low with the rubble, and rises with the rebuild. Always moving, the whole subject in frame.

## Titles

At most one title of two to four words: Inter 800, white, tight, its key word italic in a blue pill (#1a7bff; red #ff3b4e for bad news). It clears before the first rebuild. Anything counted is built in cubes.

## Layout

- 16:9: the subject in the middle, three quarters of the height; the title above it.
- 9:16: the subject in the upper two thirds, the title above; wide things (a number, a row of icons) pull the camera back until they fit with a margin.
