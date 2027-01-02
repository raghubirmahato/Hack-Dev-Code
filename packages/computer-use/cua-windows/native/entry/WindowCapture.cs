using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using DeepSeek.Cua.Protocol;
using global::Windows.Graphics.Capture;
using global::Windows.Graphics.DirectX;
using global::Windows.Graphics.DirectX.Direct3D11;
using global::Windows.Graphics.Imaging;
using global::Windows.Storage.Streams;

namespace DeepSeek.Cua.Windows;

internal sealed class WindowCapture
{
    internal static bool IsSupported => true;

    private static bool IsWgcSupported()
    {
        try
        {
            return GraphicsCaptureSession.IsSupported();
        }
        catch (Exception)
        {
            return false;
        }
    }

    internal async Task<object> Capture(AppState app, WindowState window, RequestContext context)
    {
        var geometry = window.Geometry(app, context);
        var (bitmap, captureBounds, captureMethod) = await CaptureBitmapWithFallback(
            window.Handle, geometry.Pixels, context);
        using (bitmap)
        {
            // Capture pixels can differ from the visible window bounds; the Host maps screenshot pixels to those bounds.
            using var stream = new InMemoryRandomAccessStream();
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
            context.Check();
            encoder.SetSoftwareBitmap(bitmap);
            encoder.BitmapTransform.Bounds = captureBounds;
            await encoder.FlushAsync();
            context.Check();
            if (4 * ((stream.Size + 2) / 3) > (ulong)context.Config.MaxResponseBytes)
                throw new NativeFailure("NATIVE_RESPONSE_LIMIT", "The screenshot exceeds the configured response byte limit");
            var bytes = new byte[checked((int)stream.Size)];
            using (var reader = new DataReader(stream.GetInputStreamAt(0)))
            {
                if (await reader.LoadAsync((uint)bytes.Length) != (uint)bytes.Length)
                    throw new NativeFailure("NATIVE_OPERATION", "The encoded screenshot could not be read completely");
                reader.ReadBytes(bytes);
            }

            DesktopSession.RequireInteractive();
            var current = window.Geometry(app, context);
            if (current.Pixels.Width != geometry.Pixels.Width || current.Pixels.Height != geometry.Pixels.Height || current.Dpi != geometry.Dpi)
                throw new NativeFailure("WINDOW_CHANGED", "The window size or display scale changed during capture; capture the window again");
            window.Observe(current);
            return new
            {
                mimeType = "image/png", data = Convert.ToBase64String(bytes),
                pixelWidth = captureBounds.Width, pixelHeight = captureBounds.Height,
                windowId = window.Id.ToString(CultureInfo.InvariantCulture),
                bounds = current.Bounds, coordinateSpace = "window-pixels",
                captureMethod,
            };
        }
    }

    // Try hardware WGC first (default), then WARP software D3D11 WGC, then Win32 PrintWindow for RDP/VMs.
    private static async Task<(SoftwareBitmap Bitmap, BitmapBounds Bounds, string Method)> CaptureBitmapWithFallback(
        nint hwnd, Win32.Rect bounds, RequestContext context)
    {
        context.Check();
        if (IsWgcSupported())
        {
            var budget = Stopwatch.StartNew();
            var hardwareBudgetMs = Math.Max(1, context.Config.ScreenshotTimeoutMs / 2);
            try
            {
                var (bitmap, captured) = await CaptureBitmapWgc(hwnd, D3D_DRIVER_TYPE_HARDWARE, hardwareBudgetMs, context);
                return (bitmap, captured, "wgc-hardware");
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (NativeFailure ex) when (ex.Code is "WINDOW_CHANGED" or "CANCELLED")
            {
                throw;
            }
            catch (Exception)
            {
                context.Check();
            }

            var remainingMs = Math.Max(1, context.Config.ScreenshotTimeoutMs - (int)Math.Min(int.MaxValue, budget.ElapsedMilliseconds));
            try
            {
                var (bitmap, captured) = await CaptureBitmapWgc(hwnd, D3D_DRIVER_TYPE_WARP, remainingMs, context);
                return (bitmap, captured, "wgc-warp");
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (NativeFailure ex) when (ex.Code is "WINDOW_CHANGED" or "CANCELLED")
            {
                throw;
            }
            catch (Exception)
            {
                context.Check();
            }
        }

        var printed = CaptureBitmapPrintWindow(hwnd, bounds, context);
        return (printed, new BitmapBounds { Width = (uint)printed.PixelWidth, Height = (uint)printed.PixelHeight }, "print-window");
    }

    // The caller owns the CPU bitmap. The frame wait has its own timeout; request cancellation also covers initialization and encoding.
    private static async Task<(SoftwareBitmap Bitmap, BitmapBounds Bounds)> CaptureBitmapWgc(nint hwnd, uint driverType, int timeoutMs, RequestContext context)
    {
        context.Check();
        using var device = CreateCaptureDevice(driverType);
        var item = CreateItemForWindow(hwnd);
        var size = item.Size;
        if (size.Width <= 0 || size.Height <= 0)
            throw new NativeFailure("WINDOW_CHANGED", "The window has no usable capture size");

        using var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(
            device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, size);
        using var session = pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled = false;
        context.Check();
        session.StartCapture();

        var timer = Stopwatch.StartNew();
        while (timer.Elapsed.TotalMilliseconds < timeoutMs)
        {
            context.Check();
            // WGC requires the window to be rendering
            if (Win32.IsIconic(hwnd))
                throw new NativeFailure("WINDOW_MINIMIZED", "Cannot capture a minimized window");
            using var frame = pool.TryGetNextFrame();
            if (frame is not null)
            {
                // On Windows 10 the surface can include invisible resize borders. WGC places the content at (0, 0).
                var contentSize = frame.ContentSize;
                if (contentSize.Width <= 0 || contentSize.Height <= 0 || contentSize.Width > size.Width || contentSize.Height > size.Height)
                    throw new NativeFailure("WINDOW_CHANGED",
                        $"Frame content ({contentSize.Width}x{contentSize.Height}) is empty or exceeds the capture surface ({size.Width}x{size.Height}). Capture the window again.");
                var captured = new BitmapBounds { Width = (uint)contentSize.Width, Height = (uint)contentSize.Height };

                // Keep the frame alive until GPU readback settles, even when the request is cancelled.
                var bitmap = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
                if (context.Cancellation.IsCancellationRequested)
                {
                    bitmap.Dispose();
                    context.Check();
                }
                return (bitmap, captured);
            }
            await Task.Delay(context.Config.PollIntervalMs, context.Cancellation).ConfigureAwait(false);
        }
        throw new NativeFailure("SCREENSHOT_TIMEOUT", "No capture frame arrived before the deadline; the window may be minimized, closed, or unavailable for capture");
    }

    // Software GDI fallback via PrintWindow (PW_RENDERFULLCONTENT, then legacy flag 0) for RDP sessions and VMs.
    private static SoftwareBitmap CaptureBitmapPrintWindow(nint hwnd, Win32.Rect bounds, RequestContext context)
    {
        context.Check();
        var width = bounds.Width;
        var height = bounds.Height;
        if (width <= 0 || height <= 0)
            throw new NativeFailure("WINDOW_CHANGED", "The window has no usable capture size");

        var captureWidth = width;
        var captureHeight = height;
        var offsetX = 0;
        var offsetY = 0;
        if (Win32.GetWindowRect(hwnd, out var windowRect)
            && windowRect.Width >= width && windowRect.Height >= height)
        {
            captureWidth = windowRect.Width;
            captureHeight = windowRect.Height;
            offsetX = Math.Clamp(bounds.Left - windowRect.Left, 0, captureWidth - width);
            offsetY = Math.Clamp(bounds.Top - windowRect.Top, 0, captureHeight - height);
        }

        var fullByteCount = (long)captureWidth * captureHeight * 4;
        if (fullByteCount > Array.MaxLength)
            throw new NativeFailure("NATIVE_RESPONSE_LIMIT", "The screenshot buffer exceeds the maximum supported size");

        nint windowDc = 0;
        nint memoryDc = 0;
        nint hBitmap = 0;
        nint previousObj = 0;
        try
        {
            windowDc = GetWindowDC(hwnd);
            if (windowDc == 0)
                throw new NativeFailure("UNSUPPORTED", "Could not acquire window device context for PrintWindow fallback");
            memoryDc = CreateCompatibleDC(windowDc);
            if (memoryDc == 0)
                throw new NativeFailure("NATIVE_OPERATION", "Could not create compatible device context for PrintWindow fallback");
            hBitmap = CreateCompatibleBitmap(windowDc, captureWidth, captureHeight);
            if (hBitmap == 0)
                throw new NativeFailure("NATIVE_OPERATION", "Could not allocate bitmap for PrintWindow fallback");
            previousObj = SelectObject(memoryDc, hBitmap);
            if (previousObj == 0 || previousObj == HGDI_ERROR)
                throw new NativeFailure("NATIVE_OPERATION", "Could not select bitmap into device context for PrintWindow fallback");
            if (!PrintWindow(hwnd, memoryDc, PW_RENDERFULLCONTENT) && !PrintWindow(hwnd, memoryDc, 0))
                throw new NativeFailure("UNSUPPORTED", "PrintWindow fallback could not render the window surface");

            // Deselect hBitmap before GetDIBits as required by Win32 GDI.
            SelectObject(memoryDc, previousObj);
            previousObj = 0;

            var info = new BITMAPINFO
            {
                bmiHeader = new BITMAPINFOHEADER
                {
                    biSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(),
                    biWidth = captureWidth,
                    biHeight = -captureHeight, // top-down BGRA
                    biPlanes = 1,
                    biBitCount = 32,
                    biCompression = BI_RGB,
                },
            };
            var rawBgra = new byte[(int)fullByteCount];
            var copiedLines = GetDIBits(memoryDc, hBitmap, 0, (uint)captureHeight, rawBgra, ref info, DIB_RGB_COLORS);
            if (copiedLines != captureHeight)
                throw new NativeFailure("NATIVE_OPERATION", "GetDIBits failed to read PrintWindow pixels");

            byte[] bgra;
            if (offsetX == 0 && offsetY == 0 && captureWidth == width && captureHeight == height)
            {
                bgra = rawBgra;
            }
            else
            {
                bgra = new byte[width * height * 4];
                var rowBytes = width * 4;
                var srcStride = captureWidth * 4;
                for (var y = 0; y < height; y++)
                {
                    var srcOffset = (offsetY + y) * srcStride + offsetX * 4;
                    Buffer.BlockCopy(rawBgra, srcOffset, bgra, y * rowBytes, rowBytes);
                }
            }

            // Force opaque alpha because GDI PrintWindow compatible bitmaps carry undefined/zero alpha bytes.
            for (var i = 3; i < bgra.Length; i += 4)
            {
                bgra[i] = 255;
            }
            context.Check();
            return SoftwareBitmap.CreateCopyFromBuffer(
                bgra.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Premultiplied);
        }
        finally
        {
            if (previousObj != 0 && previousObj != HGDI_ERROR && memoryDc != 0) SelectObject(memoryDc, previousObj);
            if (hBitmap != 0) DeleteObject(hBitmap);
            if (memoryDc != 0) DeleteDC(memoryDc);
            if (windowDc != 0) ReleaseDC(hwnd, windowDc);
        }
    }

    private static GraphicsCaptureItem CreateItemForWindow(nint hwnd)
    {
        var initHr = RoInitialize(RO_INIT_MULTITHREADED);
        if (initHr < 0 && initHr != RPC_E_CHANGED_MODE)
            Marshal.ThrowExceptionForHR(initHr);

        nint className = 0;
        nint itemPointer = 0;
        IGraphicsCaptureItemInterop? factory = null;
        try
        {
            className = WindowsRuntimeMarshal.StringToHString("Windows.Graphics.Capture.GraphicsCaptureItem");
            var interopIid = typeof(IGraphicsCaptureItemInterop).GUID;
            Marshal.ThrowExceptionForHR(RoGetActivationFactory(className, in interopIid, out factory));
            var itemIid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
            Marshal.ThrowExceptionForHR(factory.CreateForWindow(hwnd, in itemIid, out itemPointer));
            return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(itemPointer);
        }
        finally
        {
            if (itemPointer != 0) Marshal.Release(itemPointer);
            if (factory is not null) Marshal.ReleaseComObject(factory);
            if (className != 0) WindowsRuntimeMarshal.FreeHString(className);
            // S_OK and S_FALSE require a matching call on this thread; RPC_E_CHANGED_MODE does not.
            if (initHr >= 0) RoUninitialize();
        }
    }

    private static IDirect3DDevice CreateCaptureDevice(uint driverType)
    {
        nint d3dDevice = 0;
        nint immediateContext = 0;
        nint dxgiDevice = 0;
        nint winrtDevice = 0;
        try
        {
            Marshal.ThrowExceptionForHR(D3D11CreateDevice(
                0, driverType, 0, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                0, 0, D3D11_SDK_VERSION, out d3dDevice, out _, out immediateContext));
            var dxgiDeviceIid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d3dDevice, ref dxgiDeviceIid, out dxgiDevice));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice, out winrtDevice));
            return (IDirect3DDevice)Marshal.GetObjectForIUnknown(winrtDevice);
        }
        finally
        {
            // The projection owns its references; release only the raw references returned by the native APIs.
            if (winrtDevice != 0) Marshal.Release(winrtDevice);
            if (dxgiDevice != 0) Marshal.Release(dxgiDevice);
            if (immediateContext != 0) Marshal.Release(immediateContext);
            if (d3dDevice != 0) Marshal.Release(d3dDevice);
        }
    }

    private const uint RO_INIT_MULTITHREADED = 1;
    private const int RPC_E_CHANGED_MODE = unchecked((int)0x80010106);
    private const uint D3D_DRIVER_TYPE_HARDWARE = 1;
    private const uint D3D_DRIVER_TYPE_WARP = 5;
    private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
    private const uint D3D11_SDK_VERSION = 7;
    private const uint PW_RENDERFULLCONTENT = 0x00000002;
    private const uint BI_RGB = 0;
    private const uint DIB_RGB_COLORS = 0;
    private static readonly nint HGDI_ERROR = -1;

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO
    {
        public BITMAPINFOHEADER bmiHeader;
        public uint bmiColors;
    }

    [ComImport]
    [Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IGraphicsCaptureItemInterop
    {
        [PreserveSig]
        int CreateForWindow(nint window, in Guid iid, out nint result);

        [PreserveSig]
        int CreateForMonitor(nint monitor, in Guid iid, out nint result);
    }

    [DllImport("combase.dll", ExactSpelling = true)]
    private static extern int RoInitialize(uint initType);

    [DllImport("combase.dll", ExactSpelling = true)]
    private static extern void RoUninitialize();

    [DllImport("combase.dll", ExactSpelling = true)]
    private static extern int RoGetActivationFactory(nint activatableClassId, in Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IGraphicsCaptureItemInterop factory);

    [DllImport("d3d11.dll", ExactSpelling = true)]
    private static extern int D3D11CreateDevice(nint pAdapter, uint driverType, nint software, uint flags,
        nint pFeatureLevels, uint featureLevels, uint sdkVersion,
        out nint ppDevice, out uint pFeatureLevel, out nint ppImmediateContext);

    [DllImport("d3d11.dll", ExactSpelling = true)]
    private static extern int CreateDirect3D11DeviceFromDXGIDevice(nint dxgiDevice, out nint graphicsDevice);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint GetWindowDC(nint hWnd);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern int ReleaseDC(nint hWnd, nint hDC);

    [DllImport("user32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PrintWindow(nint hWnd, nint hdcBlt, uint nFlags);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    private static extern nint CreateCompatibleDC(nint hdc);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteDC(nint hdc);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    private static extern nint CreateCompatibleBitmap(nint hdc, int cx, int cy);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    private static extern nint SelectObject(nint hdc, nint h);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteObject(nint ho);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    private static extern int GetDIBits(nint hdc, nint hbm, uint start, uint cLines,
        [Out] byte[] lpvBits, ref BITMAPINFO lpbmi, uint usage);
}
