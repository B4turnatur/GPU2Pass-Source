# Additional terms

GPU2Pass Open, Copyright (C) 2026 [Baturnatur](https://github.com/B4turnatur)

This program is free software under the GNU General Public License, version 3 only (see [LICENSE](LICENSE)). The following terms are
added under section 7 of that license. They apply to every file that says so in its header.

1. **Author attribution (section 7 b).** Keep the copyright notices and the file [AUTHORS](AUTHORS). A program that contains this
   material, in source or compiled form, changed or not, has to show the following notice in its Appropriate Legal Notices. For a
   program with a window that is the "Info" or "About" page, for a command line program the output of `--version`:

   > Based on GPU2Pass by Baturnatur, https://github.com/B4turnatur

2. **Origin (section 7 c).** Do not misrepresent where this material comes from. Mark modified versions in a reasonable way as
   different from the original.

3. **Names (section 7 d and e).** This license grants no rights to the names "GPU2Pass" and "Baturnatur" or to the logo, except as
   needed for the notice above and to describe where the material comes from. Give a modified version you publish its own name.

4. **Additional permission under GNU GPL version 3 section 7.** If you modify this program, or any covered work, by linking or
   combining it with the NVIDIA CUDA Toolkit, the NVIDIA Video Codec SDK or the NVIDIA driver libraries (or modified versions of
   them), containing parts covered by the terms of NVIDIA's license agreements for them, the licensors of this program grant you
   additional permission to convey the resulting work. Those NVIDIA parts do not become subject to the GPL.

   In practice this is about `g2pnv.exe`: the kernels compiled with `nvcc` contain small parts of the toolkit (half precision
   header, device math library), and the program calls `nvcuda.dll` and `nvEncodeAPI64.dll` of the driver. This repository itself
   contains no files from NVIDIA's SDKs.

Files by others keep their own licenses, see [licenses/README.txt](licenses/README.txt).
