"""pyloudnorm's integrated loudness (ITU-R BS.1770-4, K-weighting and gating), for the phone
(docs/mobile/PARITY.md). The same filters, blocks and gates as pyloudnorm 0.2.0's Meter; the
filters run through phone_compat.scipy_signal.lfilter.

Ported from pyloudnorm 0.2.0, Copyright (c) 2021 Steinmetz, Christian J. and Reiss, Joshua D.,
under the MIT licence: Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use, copy, modify,
merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions: The
above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND.
"""

from __future__ import annotations

import warnings

import numpy as np

from . import scipy_signal

__version__ = "0.2.0+phone"


class IIRfilter:
    """A biquad from the RBJ cookbook, as pyloudnorm builds it (the K-weighting types only)."""

    def __init__(self, G, Q, fc, rate, filter_type, passband_gain=1.0):
        self.G, self.Q, self.fc, self.rate = G, Q, fc, rate
        self.filter_type = filter_type
        self.passband_gain = passband_gain

    def generate_coefficients(self):
        A = 10 ** (self.G / 40.0)
        w0 = 2.0 * np.pi * (self.fc / self.rate)
        alpha = np.sin(w0) / (2.0 * self.Q)
        if self.filter_type == "high_shelf":
            b0 = A * ((A + 1) + (A - 1) * np.cos(w0) + 2 * np.sqrt(A) * alpha)
            b1 = -2 * A * ((A - 1) + (A + 1) * np.cos(w0))
            b2 = A * ((A + 1) + (A - 1) * np.cos(w0) - 2 * np.sqrt(A) * alpha)
            a0 = (A + 1) - (A - 1) * np.cos(w0) + 2 * np.sqrt(A) * alpha
            a1 = 2 * ((A - 1) - (A + 1) * np.cos(w0))
            a2 = (A + 1) - (A - 1) * np.cos(w0) - 2 * np.sqrt(A) * alpha
        elif self.filter_type == "high_pass":
            b0 = (1 + np.cos(w0)) / 2
            b1 = -(1 + np.cos(w0))
            b2 = (1 + np.cos(w0)) / 2
            a0 = 1 + alpha
            a1 = -2 * np.cos(w0)
            a2 = 1 - alpha
        else:
            raise ValueError(f"filter type {self.filter_type} is not available on the phone")
        return np.array([b0, b1, b2]) / a0, np.array([a0, a1, a2]) / a0

    def apply_filter(self, data):
        b, a = self.generate_coefficients()
        return self.passband_gain * scipy_signal.lfilter(b, a, data)


class Meter:
    def __init__(self, rate, filter_class="K-weighting", block_size=0.400, overlap=0.75):
        if filter_class != "K-weighting":
            raise ValueError("only K-weighting is available on the phone")
        self.rate = rate
        self.filter_class = filter_class
        self.block_size = block_size
        self.overlap = overlap
        self.blockwise_loudness = []
        self._filters = {
            "high_shelf": IIRfilter(4.0, 1 / np.sqrt(2), 1500.0, rate, "high_shelf"),
            "high_pass": IIRfilter(0.0, 0.5, 38.0, rate, "high_pass"),
        }

    def integrated_loudness(self, data):
        input_data = data.copy()
        if input_data.ndim == 1:
            input_data = np.reshape(input_data, (input_data.shape[0], 1))
        if input_data.shape[0] < self.block_size * self.rate:
            raise ValueError("Audio must have length greater than the block size.")
        num_channels = input_data.shape[1]
        num_samples = input_data.shape[0]
        for filter_stage in self._filters.values():
            for ch in range(num_channels):
                input_data[:, ch] = filter_stage.apply_filter(input_data[:, ch])
        G = [1.0, 1.0, 1.0, 1.41, 1.41]
        T_g = self.block_size
        Gamma_a = -70.0
        step = 1.0 - self.overlap
        T = num_samples / self.rate
        num_blocks = int(np.round(((T - T_g) / (T_g * step))) + 1)
        j_range = np.arange(0, num_blocks)
        z = np.zeros(shape=(num_channels, num_blocks))
        for i in range(num_channels):
            for j in j_range:
                lo = int(T_g * (j * step) * self.rate)
                hi = int(T_g * (j * step + 1) * self.rate)
                z[i, j] = (1.0 / (T_g * self.rate)) * np.sum(np.square(input_data[lo:hi, i]))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            loud = [-0.691 + 10.0 * np.log10(np.sum([G[i] * z[i, j] for i in range(num_channels)])) for j in j_range]
        self.blockwise_loudness = loud
        J_g = [j for j, l_j in enumerate(loud) if l_j >= Gamma_a]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            z_avg_gated = [np.mean([z[i, j] for j in J_g]) for i in range(num_channels)]
        Gamma_r = -0.691 + 10.0 * np.log10(np.sum([G[i] * z_avg_gated[i] for i in range(num_channels)])) - 10.0
        J_g = [j for j, l_j in enumerate(loud) if (l_j > Gamma_r and l_j > Gamma_a)]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            z_avg_gated = np.nan_to_num(np.array([np.mean([z[i, j] for j in J_g]) for i in range(num_channels)]))
        with np.errstate(divide="ignore"):
            return -0.691 + 10.0 * np.log10(np.sum([G[i] * z_avg_gated[i] for i in range(num_channels)]))
