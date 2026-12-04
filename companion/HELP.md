## Better Art-Net

An Art-Net module with an animation engine, based on the Generic Art-Net module.

This module will transmit ArtNet packets to the ip and universes you specify below. One connection can send several universes, and an animation can change channels in all of them at once.

The Receiver IP can be either:

- The IP address of a single node (unicast). This is the recommended mode.
- A broadcast address, such as `2.255.255.255`, `10.255.255.255`, your subnet broadcast address (eg `192.168.1.255`) or `255.255.255.255`. Every node on the network then receives the data. Use this only on small or dedicated lighting networks.

### Config

- Universes: the universes to send, separated by commas, eg `0, 1` (up to 16; a range such as `0-3` also works). Every universe is sent to every IP address, and a node only outputs the universes it is set up for, so two universes on one node need nothing more. The first universe is the default universe: a channel written without a universe, such as `"5"` in an animation, is in it
- Also send to: more IP addresses, separated by commas, that get exactly the same packets as the Receiver IP. Useful to watch the output on a visualiser while the lights keep running, eg `127.0.0.1` for one on the same computer. Each frame is built once and sent to every address, so a second target costs one more UDP packet per frame (about 20 KB/s at 40fps). Entries which are not an IP address are ignored with a warning
- Keepalive interval: how often the current values are sent while nothing is changing (default 1000ms)
- Animation tick interval: how often values are updated and sent while an animation or fade is running (default 25ms, which is 40fps)
- Panic state: a JSON object of channel to value, applied by the Panic action, eg `{"1": 255, "2": 255, "3": 255}`. A channel can name its universe, eg `"1/5"`. Channels which are not listed keep their current value

### Actions

- Set Value: Set a channel in the universe to the specified value
- Set Complex Value: Set multiple channels in the universe to their specified values, written as `channel,value;channel,value;`. A range of channels can be set to the same value, eg `1-20,127;`. A channel or range can name another universe, eg `1/1-20,127;`
- Set Consecutive Values: Set a run of channels starting from a start channel, written as `value,value,value`. Useful for fixtures which use multiple channels, as only the start channel needs changing
- Offset Value: Offset a value by a set amount
- Play Animation: Play a sequence of steps, see below
- Stop Animation: Stop the running animation. Either freeze every channel at its current value, or fade every channel to 0 over a set time
- Panic: Stop the running animation and instantly apply the panic state from the config

Each of the Set and Offset actions has a Universe option, which must be one of the universes in the config, and can fade to the new value by setting a fade time.

Only one animation runs at a time. Starting an animation, Stop or Panic stops whatever is running, and channels stay at the value they had reached (they do not jump to their targets). The Set and Offset actions also stop a running animation, but fades started by other Set and Offset actions keep going unless they are on the same channel.

Any of the numeric fields can use variables and expressions, by switching the field to expression mode. Existing 'by Custom Variable' actions have been converted to the equivalent action using expressions.

### Animations

The steps of the Play Animation action are a JSON array. You can paste the JSON directly, or use a variable such as `$(custom:anim_win)`.

```json
[
	{ "v": { "1": 255, "5": 255 }, "f": 200, "w": 80 },
	{ "v": { "9": 255, "13": 255 }, "f": 200, "w": 80 },
	{ "v": { "1": 0, "5": 0 }, "f": 400, "w": 0 }
]
```

Each step has:

- `v`: the channels to change, as channel to value (whole numbers 0-255). A channel is either a channel number (1-512) in the default universe, eg `"5"`, or a universe and channel number, eg `"1/5"` for channel 5 of universe 1. Channels which are not listed are left alone
- `f`: fade time in ms. `0` (the default) snaps to the value
- `w`: the time in ms from the start of this step until the next step starts. Defaults to `0`

Steps overlap when `w` is shorter than `f`, and a `w` of `0` starts the next step at the same time. When a step changes a channel that is still fading, that fade stops and the new one starts from the current value.

Timing is measured from the start of the animation, so long animations do not drift.

When the animation ends, the channels keep their last values. With a loop, the steps start again once the `w` of the last step has passed, so a looping animation needs at least one step with a `w` above 0. "Number of plays" is the total number of times the steps are played.

#### Loop and name in the steps

The steps can also carry their own loop and name, so that whatever fills the variable decides how often the animation plays and what it is called. Wrap the array in an object:

```json
{ "name": "win_red", "loop": "count", "loop_count": 3, "steps": [{ "v": { "1": 255 }, "f": 200, "w": 400 }] }
```

- `name`: shown in `anim_name` and matched by the "Animation playing" feedback. Used when the Name option of the action is empty
- `loop`: `"none"` (the default), `"infinite"` or `"count"`
- `loop_count`: the total number of plays. Required when `loop` is `"count"`

With the Loop option of the action set to "From the steps" (the default for new actions), this loop is used, and a plain array plays once. Choosing any other Loop option in the action overrides the loop in the steps.

If the steps are invalid, or change a universe that is not in the config, nothing is played. The error is logged and shown in the `last_error` variable.

#### Examples

These examples use RGB fixtures with 3 channels each, starting at channel 1 (red 1, green 2, blue 3, then red 4, green 5, blue 6, and so on). Only the first 5 fixtures are shown; add more steps in the same pattern for the rest.

Wipe: fill the stage with red from left to right, then hold.

```json
[
	{ "v": { "1": 255, "2": 0, "3": 0 }, "f": 150, "w": 60 },
	{ "v": { "4": 255, "5": 0, "6": 0 }, "f": 150, "w": 60 },
	{ "v": { "7": 255, "8": 0, "9": 0 }, "f": 150, "w": 60 },
	{ "v": { "10": 255, "11": 0, "12": 0 }, "f": 150, "w": 60 },
	{ "v": { "13": 255, "14": 0, "15": 0 }, "f": 150, "w": 0 }
]
```

Chase: a single blue light runs along the fixtures. Set Loop to "Loop forever".

```json
[
	{ "v": { "3": 255, "15": 0 }, "f": 0, "w": 120 },
	{ "v": { "6": 255, "3": 0 }, "f": 0, "w": 120 },
	{ "v": { "9": 255, "6": 0 }, "f": 0, "w": 120 },
	{ "v": { "12": 255, "9": 0 }, "f": 0, "w": 120 },
	{ "v": { "15": 255, "12": 0 }, "f": 0, "w": 120 }
]
```

Breathe: slowly fade all fixtures white up and down. Set Loop to "Loop forever".

```json
[
	{
		"v": {
			"1": 255,
			"2": 255,
			"3": 255,
			"4": 255,
			"5": 255,
			"6": 255,
			"7": 255,
			"8": 255,
			"9": 255,
			"10": 255,
			"11": 255,
			"12": 255,
			"13": 255,
			"14": 255,
			"15": 255
		},
		"f": 2000,
		"w": 2000
	},
	{
		"v": {
			"1": 20,
			"2": 20,
			"3": 20,
			"4": 20,
			"5": 20,
			"6": 20,
			"7": 20,
			"8": 20,
			"9": 20,
			"10": 20,
			"11": 20,
			"12": 20,
			"13": 20,
			"14": 20,
			"15": 20
		},
		"f": 2000,
		"w": 2000
	}
]
```

Two universes: the first fixture of universe 0 and the first fixture of universe 1 fade to red together, then the second fixture of each follows. With `0, 1` in the config, `"1"` and `"0/1"` are the same channel.

```json
[
	{ "v": { "0/1": 255, "0/2": 0, "0/3": 0, "1/1": 255, "1/2": 0, "1/3": 0 }, "f": 300, "w": 150 },
	{ "v": { "0/4": 255, "0/5": 0, "0/6": 0, "1/4": 255, "1/5": 0, "1/6": 0 }, "f": 300, "w": 0 }
]
```

### Variables

- `anim_state`: `idle` or `playing`. Fades from the Set and Offset actions also count as playing
- `anim_name`: the name of the current or last animation. Empty for the Set and Offset actions, `fade_out` for Stop with fade out, and `panic` for Panic
- `anim_step`: the step most recently started, counting from 0
- `last_error`: the last animation error. Cleared when an animation starts successfully

### Feedbacks

- Channel Value: The value currently being sent for a channel of a universe. This can be stored into a local variable, to show the value on a button
- Animation playing: True while an animation or fade is running. Set a name to only match an animation with that name
