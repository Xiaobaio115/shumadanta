# FSRCNN model attribution

Pretrained FSRCNN_x2.pb by Saafke (Saafke/FSRCNN_Tensorflow), Apache-2.0; full license in FSRCNN-LICENSE.txt and pinned source in fsrcnn-manifest.json. The model uses a subpixel output layer. Research: Dong, Loy and Tang, Accelerating the Super-Resolution Convolutional Neural Network (ECCV 2016); Shi et al., Real-Time Single Image and Video Super-Resolution Using an Efficient Sub-Pixel Convolutional Neural Network.

Our Python runner independently implements NCHW depth-to-space, tiled inference and alpha-safe composition. OpenCV dnn_superres 4.13.0 documentation/source was consulted for the model's YCrCb input/output convention; the runner does not bundle that C++ module or install opencv-contrib. Existing OpenCV dependency notices continue to apply. This model estimates missing luminance detail; it cannot guarantee faithful recovery of faces or text.
