//
//  initShaders.js
//

// 编译错误打到控制台和页面上：alert 会卡住页面，调试和截图都不方便
function reportShaderError( msg )
{
    console.error( msg );
    var box = document.getElementById( 'shader-error' );
    if ( !box ) {
        box = document.createElement( 'pre' );
        box.id = 'shader-error';
        box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:40%;overflow:auto;'
            + 'margin:0;padding:12px;background:#2a0d0d;color:#ffd9d9;font:12px/1.5 monospace;z-index:99';
        document.body.appendChild( box );
    }
    box.textContent += msg.replace( /<[^>]+>/g, '' ) + '\n';
}

function initShaders( gl, vertexShaderId, fragmentShaderId )
{
    var vertShdr;
    var fragShdr;

    var vertElem = document.getElementById( vertexShaderId );
    if ( !vertElem ) {
        reportShaderError( "Unable to load vertex shader " + vertexShaderId );
        return null;
    }
    else {
        vertShdr = gl.createShader( gl.VERTEX_SHADER );
        gl.shaderSource( vertShdr, vertElem.textContent.replace(/^\s+|\s+$/g, '' ));
        gl.compileShader( vertShdr );
        if ( !gl.getShaderParameter(vertShdr, gl.COMPILE_STATUS) ) {
            reportShaderError( "Vertex shader " + vertexShaderId + " failed: " + gl.getShaderInfoLog( vertShdr ) );
            return null;
        }
    }

    var fragElem = document.getElementById( fragmentShaderId );
    if ( !fragElem ) {
        reportShaderError( "Unable to load fragment shader " + fragmentShaderId );
        return null;
    }
    else {
        fragShdr = gl.createShader( gl.FRAGMENT_SHADER );
        gl.shaderSource( fragShdr, fragElem.textContent.replace(/^\s+|\s+$/g, '' ) );
        gl.compileShader( fragShdr );
        if ( !gl.getShaderParameter(fragShdr, gl.COMPILE_STATUS) ) {
            reportShaderError( "Fragment shader " + fragmentShaderId + " failed: " + gl.getShaderInfoLog( fragShdr ) );
            return null;
        }
    }

    var program = gl.createProgram();
    gl.attachShader( program, vertShdr );
    gl.attachShader( program, fragShdr );
    gl.linkProgram( program );

    if ( !gl.getProgramParameter(program, gl.LINK_STATUS) ) {
        reportShaderError( "Program " + vertexShaderId + " / " + fragmentShaderId + " failed to link: "
            + gl.getProgramInfoLog( program ) );
        return null;
    }

    return program;
}
