# Formula gallery

Completed LaTeX expressions upgrade during streaming. Ghostty/Kitty typeset inline and display math; text terminals retain structural layouts.

## Three classical results

**1. The Gaussian integral**

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

The area under this bell curve is $\sqrt{\pi}$.

**2. The Basel problem**

$$
\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}
$$

The sum of the reciprocal squares converges to $\pi^2/6$.

**3. Small-angle approximation**

$$
\sin(\theta) \approx \theta
$$

This approximation applies when $\theta$ is close to zero, measured in radians.

## Text and tall formulas

$$
\text{准确率} = \frac{TP + TN}{\text{全部样本}}
$$

A mean such as $\displaystyle\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i$, too tall for its line, gets rows of its own, and the text goes on after it.

## Fractions and radicals

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$

$$
\frac{1}{1+\frac{1}{x}} + \sqrt[3]{x+1}
$$

## Scripts and limits

$$
\sum_{k=1}^{n} k^2 = \frac{n(n+1)(2n+1)}{6}
$$

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

$$
a\sin^2 x + b\cos^2 x = 1
$$

## Matrices and piecewise functions

$$
A = \begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}
$$

$$
f(x) = \begin{cases}x^2 & x\ge 0 \\ -x & x<0\end{cases}
$$

## Aligned equations

$$
\begin{aligned}a &= b+c \\ d &= e+f\end{aligned}
$$

Inline $x^2 + \alpha$ stays compact, and `\sqrt{x}` inside code stays literal.

Narrow layouts use labeled compact text or original TeX rather than chopping up fraction bars and matrices. Unsupported notation retains native text/source.
